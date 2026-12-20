<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { prebuilt, rows as defaults } from 'virtual:default-project'
  import { fetchPreview, projectKey } from './preview-file'
  import { columns, hasCells, parseCells, parseCsv, validateRows, writeCsv, type SocketRow } from './layout'
  import type { Preview, Request, Response } from './model'
  import type { Viewer } from './preview'

  const storageKey = 'gridfinity-socket-gen:rows:v1'
  const presets = Map.groupBy(defaults, row => row.set ?? '')
  for (const [name, entries] of presets) {
    if (!name || entries.some(row => row.size?.includes('?'))) presets.delete(name)
  }

  let rows = $state(loadRows())
  const { errors, sets } = $derived(validateRows(rows))
  const buildSets = $derived(errors.length ? [] : sets)
  const errorsByRow = $derived(Map.groupBy(errors, error => error.row))
  const validationMessage = $derived(errors[0] ? `Row ${errors[0].row + 1}: ${errors[0].message}` : '')
  let sheetError = $state<string>()
  let presetName = $state('')
  let preset: HTMLSelectElement
  let sheet: HTMLTableSectionElement
  let canvas: HTMLCanvasElement

  let viewer: Viewer | undefined
  let worker: Worker | undefined
  let fetching: AbortController | undefined
  let version = $state(0)
  let active = $state<number>()
  let shown = $state<{ version: number; summary: string; fileUrl?: string }>()
  let status = $state('')
  let canvasVisible = $state(false)
  let socketsEnabled = $state(false)
  let showSockets = $state(true)
  let started = -1
  let timer: number | undefined

  onMount(() => {
    changed()

    return () => {
      version++
      clearTimeout(timer)
      fetching?.abort()
      worker?.terminate()
      worker = undefined
    }
  })

  $effect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(rows))
    } catch {
      // The sheet still works when browser storage is unavailable.
    }
  })

  function loadRows(): SocketRow[] {
    let saved: unknown
    try {
      saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    } catch {
      // Fall back to the catalog if storage is unavailable or invalid.
    }
    if (!Array.isArray(saved)) return defaults.length ? defaults.map(row => ({ ...row })) : [{}]

    const restored = saved.flatMap((entry: unknown) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []

      const row: SocketRow = {}
      for (const { key } of columns) {
        const value: unknown = Reflect.get(entry, key)
        if (typeof value === 'string') row[key] = value
      }
      return [row]
    })
    return restored.length ? restored : [{}]
  }

  function editCell(row: SocketRow, key: keyof SocketRow, value: string) {
    row[key] = value
    changed()
  }

  function cell(row: number, column: number) {
    return sheet.rows[row]?.cells[column + 1]?.querySelector<HTMLInputElement | HTMLSelectElement>('input, select')
  }

  async function addRow(column = 0) {
    const index = rows.length
    rows.push({})
    await tick()
    cell(index, column)?.focus()
  }

  async function removeRow(index: number) {
    rows.splice(index, 1)
    if (!rows.length) rows.push({})
    changed()
    await tick()
    sheet.rows[Math.min(index, rows.length - 1)]?.querySelector('button')?.focus()
  }

  async function clearRows() {
    rows = [{}]
    changed()
    await tick()
    cell(0, 0)?.focus()
  }

  function addPreset() {
    const selected = presets.get(presetName)
    if (!selected) return

    rows.splice(rows.findLastIndex(hasCells) + 1, rows.length, ...selected.map(row => ({ ...row })))
    changed()
    presetName = ''
    preset.focus()
  }

  async function importCsv(event: Event & { currentTarget: HTMLInputElement }) {
    const input = event.currentTarget
    const file = input.files?.[0]
    if (!file) return

    const current = version
    try {
      const data = await file.arrayBuffer()
      if (input.files?.[0] !== file || current !== version) return

      rows = parseCsv(decodeCsv(data))
      changed()
    } catch (error) {
      if (input.files?.[0] === file && current === version) {
        sheetError = `${file.name}: ${error instanceof Error ? error.message : String(error)}`
      }
    } finally {
      if (input.files?.[0] === file) input.value = ''
    }
  }

  function decodeCsv(data: ArrayBuffer) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(data)
    } catch {
      return new TextDecoder('windows-1252').decode(data)
    }
  }

  function atCellEdge(field: HTMLInputElement, key: 'ArrowLeft' | 'ArrowRight') {
    const { selectionStart: start, selectionEnd: end, value } = field
    if (start === 0 && end === value.length) return true
    return start === end && start === (key === 'ArrowLeft' ? 0 : value.length)
  }

  function navigate(event: KeyboardEvent, row: number, column: number) {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return
    const { key, shiftKey, currentTarget: field } = event
    if (shiftKey && key !== 'Enter') return

    switch (key) {
      case 'Enter': row += shiftKey ? -1 : 1; break
      case 'ArrowUp': row--; break
      case 'ArrowDown': row++; break
      case 'ArrowLeft':
      case 'ArrowRight':
        if (field instanceof HTMLInputElement && !atCellEdge(field, key)) return
        column += key === 'ArrowLeft' ? -1 : 1
        break
      default: return
    }

    event.preventDefault()
    if (key === 'Enter' && row === rows.length) {
      void addRow(column)
      return
    }

    const next = cell(row, column)
    next?.focus()
    if (next instanceof HTMLInputElement) next.select()
  }

  async function paste(event: ClipboardEvent, startRow: number, startColumn: number) {
    const text = event.clipboardData?.getData('text/plain')
    if (!text || (event.currentTarget instanceof HTMLInputElement && !/[\t\r\n]/.test(text))) return
    event.preventDefault()

    try {
      const pasted = parseCells(text, '\t')
      const last = pasted.at(-1)
      if (last?.length === 1 && last[0] === '') pasted.pop()
      if (pasted.some(row => row.length + startColumn > columns.length)) {
        throw new Error('Pasted cells extend past the last column.')
      }

      for (const [index, values] of pasted.entries()) {
        const row = { ...rows[startRow + index] }
        for (const [column, value] of values.entries()) row[columns[startColumn + column].key] = value.trim()
        rows[startRow + index] = row
      }
      changed()
      await tick()
      cell(startRow, startColumn)?.focus()
    } catch (error) {
      sheetError = error instanceof Error ? error.message : String(error)
    }
  }

  function saveFile(name: string, file: Blob | string) {
    const url = typeof file === 'string' ? file : URL.createObjectURL(file)
    const link = document.createElement('a')
    link.href = url
    link.download = name
    link.click()
    if (typeof file !== 'string') setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  function downloadCsv() {
    saveFile('sockets.csv', new Blob([writeCsv(rows)], { type: 'text/csv;charset=utf-8' }))
  }

  function downloadModel() {
    if (shown?.fileUrl) return saveFile('sockets.3mf', shown.fileUrl)

    status = 'Preparing 3MF…'
    send({ type: 'export', sets: buildSets })
  }

  function changed() {
    version++
    if (fetching) {
      fetching.abort()
      fetching = undefined
      active = undefined
    }
    sheetError = undefined
    clearTimeout(timer)
    timer = undefined
    if (!buildSets.length) {
      status = ''
      hidePreview()
      return
    }

    timer = window.setTimeout(() => {
      timer = undefined
      build()
    }, 300)
  }

  function hidePreview() {
    canvasVisible = false
    socketsEnabled = false
  }

  function build() {
    if (!buildSets.length || active !== undefined || started === version) return
    started = version
    if (prebuilt && projectKey(buildSets) === prebuilt.key) {
      void showDefault(prebuilt.previewUrl, prebuilt.fileUrl)
      return
    }

    buildInWorker()
  }

  async function showDefault(previewUrl: string, fileUrl: string) {
    const request = fetching = new AbortController()
    const current = active = version
    status = 'Loading preview…'
    try {
      const preview = await fetchPreview(previewUrl, request.signal)
      if (request.signal.aborted) return

      await show(preview, current, fileUrl)
    } catch {
      if (request.signal.aborted) return

      fetching = undefined
      buildInWorker()
      return
    }
    if (request.signal.aborted) return

    fetching = undefined
    finish()
  }

  function buildInWorker() {
    status = 'Generating preview…'
    send({ type: 'build', sets: buildSets })
  }

  function send(request: Request) {
    active = version
    try {
      if (!worker) {
        worker = new Worker(new URL('./generator.worker.ts', import.meta.url), { type: 'module' })
        worker.onmessage = receive
        worker.onerror = fail
      }
      worker.postMessage(request)
    } catch {
      fail()
    }
  }

  async function receive({ data }: MessageEvent<Response>) {
    if (data.type === 'file') saveFile('sockets.3mf', new Blob([data.data], { type: 'model/3mf' }))

    if (active === version) {
      switch (data.type) {
        case 'preview': await show(data.preview, version); break
        case 'file': status = shown?.summary ?? ''; break
        case 'error':
          status = data.message
          if (shown?.version !== version) hidePreview()
          break
      }
    }
    if (worker) finish()
  }

  async function show(preview: Preview, current: number, fileUrl?: string) {
    const { trays, sockets: count, massGrams } = preview
    let summary = `${trays} ${trays === 1 ? 'tray' : 'trays'} · ${count} ${count === 1 ? 'socket' : 'sockets'} · ≈${Math.round(massGrams)} g`
    canvasVisible = true
    await tick() // The viewer needs the visible canvas dimensions.
    if (current !== version) return

    try {
      if (!viewer) {
        const { Viewer } = await import('./preview')
        if (current !== version) return
        viewer = new Viewer(canvas)
      }
      viewer.show(preview)
      viewer.sockets(showSockets ? 'show' : 'hide')
      socketsEnabled = true
    } catch {
      if (current !== version) return
      socketsEnabled = false
      summary += ' · 3D preview unavailable'
    }
    shown = { version: current, summary, fileUrl }
    status = summary
  }

  function fail() {
    worker?.terminate()
    worker = undefined
    shown = undefined
    if (active === version) status = 'Could not start the generator'
    finish()
  }

  function finish() {
    active = undefined
    if (timer === undefined) build()
  }
</script>

<section id="setup" aria-label="Socket project">
  <div class="toolbar">
    <label for="preset">Socket preset</label>
    <select id="preset" bind:this={preset} bind:value={presetName}>
      <option value="">Choose a product</option>
      {#each presets as [name] (name)}
        <option value={name}>{name}</option>
      {/each}
    </select>
    <button id="add-preset" type="button" disabled={!presetName} onclick={addPreset}>Add preset</button>
    <a id="submit-preset" href="./submit-preset.html">Submit a preset</a>
  </div>
  <div class="toolbar">
    <label for="import">Import CSV</label>
    <input id="import" type="file" accept=".csv,text/csv" onchange={importCsv}>
  </div>
  <div class="sheet">
    <!-- svelte-ignore a11y_no_redundant_roles (CSS grid can remove native table semantics.) -->
    <table role="table" aria-label="Sockets">
      <!-- svelte-ignore a11y_no_redundant_roles -->
      <thead role="rowgroup">
        <!-- svelte-ignore a11y_no_redundant_roles -->
        <tr role="row">
          <th scope="col" role="columnheader">#</th>
          {#each columns as { label }}
            <th scope="col" role="columnheader">{label}</th>
          {/each}
          <th scope="col" role="columnheader" aria-label="Actions"></th>
        </tr>
      </thead>
      <!-- svelte-ignore a11y_no_redundant_roles -->
      <tbody id="rows" role="rowgroup" bind:this={sheet}>
        {#each rows as row, index (row)}
          <!-- svelte-ignore a11y_no_redundant_roles -->
          <tr role="row">
            <th scope="row" role="rowheader">{index + 1}</th>
            {#each columns as column, columnIndex}
              {@const message = errorsByRow.get(index)?.find(error => error.column === column.key)?.message}
              {@const attrs = {
                'aria-label': `${column.label}, row ${index + 1}`,
                'aria-invalid': message ? true : undefined,
                title: message,
                onkeydown: (event: KeyboardEvent) => navigate(event, index, columnIndex),
                onpaste: (event: ClipboardEvent) => paste(event, index, columnIndex),
              }}
              <td role="cell">
                {#if 'choices' in column}
                  {@const value = row[column.key] ?? ''}
                  <select {...attrs} bind:value={() => row[column.key] ?? '', value => editCell(row, column.key, value)}>
                    <option value="">{column.key === 'layout' ? 'Auto' : '—'}</option>
                    {#each column.choices as choice}
                      <option value={choice}>{choice}</option>
                    {/each}
                    {#if value && !column.choices.some(choice => choice === value)}
                      <option {value} disabled>{value}</option>
                    {/if}
                  </select>
                {:else}
                  <input {...attrs} type="text" spellcheck="false" inputmode={'inputMode' in column ? column.inputMode : undefined}
                    bind:value={() => row[column.key] ?? '', value => editCell(row, column.key, value)}>
                {/if}
              </td>
            {/each}
            <td role="cell">
              <button type="button" aria-label={`Remove row ${index + 1}`} onclick={() => removeRow(index)}>×</button>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
  <p id="sheet-error" role="status">{sheetError ?? validationMessage}</p>
  <div class="toolbar">
    <button id="add-row" type="button" onclick={() => addRow()}>Add row</button>
    <button id="clear-rows" type="button" disabled={rows.length === 1 && !hasCells(rows[0])} onclick={clearRows}>Clear all</button>
    <button id="download-csv" type="button" disabled={!rows.some(hasCells)} onclick={downloadCsv}>Download CSV</button>
    <button id="download" type="button" disabled={active !== undefined || shown?.version !== version} onclick={downloadModel}>Download 3MF</button>
  </div>
  <section id="faq" aria-labelledby="faq-title">
    <h2 id="faq-title">FAQ</h2>
    <details>
      <summary>How do I import sockets from a spreadsheet?</summary>
      <ol>
        <li>Put the column names from the example in the first row of your sheet, in the same order.</li>
        <li>Give each socket its own row, even if two are the same. Use a dot for decimals, like <code>17.2</code>.
          You can skip <code>set</code> and <code>layout</code> or leave their cells blank.</li>
        <li>Export as CSV with commas as the separator. Use <strong>Import CSV</strong> to choose the file. This replaces the rows on the page.</li>
      </ol>
      <p>Example export:</p>
      <pre><code>system,size,diameter_mm,length_mm,set,layout
metric,10,17,29,Shallow,upright
metric,11,17.2,29,Shallow,</code></pre>
      <ul>
        <li><code>system</code>: <code>metric</code> or <code>imperial</code>.</li>
        <li><code>size</code>: What goes on the label, like <code>10</code> or <code>7/16</code>. Set this column to text before typing fractions so they don’t turn into dates.</li>
        <li><code>diameter_mm</code>: Outside diameter in mm. Must be more than 11 mm.</li>
        <li><code>length_mm</code>: End-to-end length in mm. Must be more than zero.</li>
        <li><code>set</code>: Give sockets the same name to keep them together. Unnamed sockets go together too. Metric and imperial sockets stay separate.</li>
        <li><code>layout</code>: <code>flat</code> (on its side) or <code>upright</code> (standing up).
          Blank means flat unless the set has <code>upright</code> rows and no <code>flat</code> rows.</li>
      </ul>
    </details>
    <details>
      <summary>How do I measure my sockets?</summary>
      <p>Use calipers to measure the overall length and outside diameter in millimeters.
        Enter the exact measurements, or round the diameter up slightly for a looser fit.
        Upright wells add 0.3 mm to the diameter. Flat cradles first round it up to a whole millimeter, then add 0.3–0.5 mm.</p>
    </details>
    <details>
      <summary>Why did OrcaSlicer reset my colors when I changed printers?</summary>
      <p><strong>OrcaSlicer 2.5.3 and newer</strong> open the 3MF directly on your current printer with all five filament slots, colors, and plates intact (assuming your printer has multi-material or single-extruder multi-material enabled).</p>
      <p><strong>OrcaSlicer 2.4.x and earlier</strong> load the embedded <code>Default Printer</code> profile instead.
        If <strong>Preferences → Remember printer configuration</strong> is enabled, switching to your own printer replaces the five project filaments with that printer’s remembered filaments, and adding slots back clamps slots 3–5 to slot 1 (merging metric label text with the label body).
        Upgrade to OrcaSlicer 2.5.3+, or uncheck <strong>Remember printer configuration</strong> in Preferences before switching printers.</p>
    </details>
  </section>
</section>
<section id="preview" aria-label="Project preview">
  <div class="toolbar">
    <p id="status" role="status">{status}</p>
    <label><input id="sockets" type="checkbox" bind:checked={showSockets} disabled={!socketsEnabled}
      onchange={event => viewer?.sockets(event.currentTarget.checked ? 'show' : 'hide')}> Show sockets</label>
  </div>
  <canvas bind:this={canvas} hidden={!canvasVisible} aria-label="Assembled tray preview"></canvas>
</section>
