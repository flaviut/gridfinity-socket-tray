declare module 'virtual:default-project' {
  export const rows: import('./layout').SocketRow[]
  export const prebuilt: import('./preview-file').PrebuiltProject | undefined
}
