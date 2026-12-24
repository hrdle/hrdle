declare module '*.md' {
  const content: string;
  export default content;
}

declare module '*.tmpl' {
  const content: string;
  export default content;
}

/** A file embedded in the compiled binary, imported with `with { type: 'file' }`: its path. */
declare module '*.wasm' {
  const path: string;
  export default path;
}

declare module '*.txt.gz' {
  const path: string;
  export default path;
}
