declare module 'better-sqlite3-multiple-ciphers' {
  export default class Database {
    constructor(file: string, options?: { readonly?: boolean });
    pragma(source: string): unknown;
    function(name: string, options: { deterministic?: boolean }, fn: (...args: unknown[]) => unknown): this;
  }
}
