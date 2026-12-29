export interface TestPostgresConnection {
  host: string;
  port: number;
  user: string;
  password: string;
  adminDatabase: string;
  templateDatabase: string;
}

declare module 'vitest' {
  export interface ProvidedContext {
    testPostgres: TestPostgresConnection;
  }
}
