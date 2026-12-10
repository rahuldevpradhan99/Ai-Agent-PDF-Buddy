declare module 'node:sqlite' {
  export type SQLInputValue = null | number | bigint | string | NodeJS.ArrayBufferView;
  export type SQLOutputValue = null | number | bigint | string | Uint8Array;

  export interface RunResult {
    changes: number | bigint;
    lastInsertRowid: number | bigint;
  }

  export interface StatementSync {
    all(...params: SQLInputValue[]): Array<Record<string, SQLOutputValue>>;
    get(...params: SQLInputValue[]): Record<string, SQLOutputValue> | undefined;
    run(...params: SQLInputValue[]): RunResult;
  }

  export interface DatabaseOptions {
    open?: boolean;
    readOnly?: boolean;
    enableForeignKeys?: boolean;
  }

  export class DatabaseSync {
    constructor(location: string, options?: DatabaseOptions);
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    close(): void;
  }
}
