declare module '*.sql' {
  const text: string;
  export default text;
}
declare module 'sql.js/dist/sql-wasm.js' {
  const init: (opts: any) => Promise<any>;
  export default init;
}
declare const __WASM_BASE64__: string;
