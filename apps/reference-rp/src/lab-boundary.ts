export const bindAddress = "127.0.0.1";
export const rpId = "localhost";
export const defaultPort = 36739;

export class LabFault extends Error {
  readonly code: string;
  readonly exitCode: 2 | 3;

  constructor(code: string, exitCode: 2 | 3 = 2) {
    super(code);
    this.name = "LabFault";
    this.code = code;
    this.exitCode = exitCode;
  }
}

export interface LabDatabase {
  verify(): Promise<void>;
  close(): Promise<void>;
}

export function labOrigin(port: number): string {
  return `http://${rpId}:${port}`;
}

const productionNames =
  /^(?:DATABASE(?:_|$)|POSTGRES(?:_|$)|DB_(?:HOST|PORT|NAME|USER|PASSWORD|URL|SSL)|PG[A-Z_]|NODE_PG_FORCE_NATIVE$|PORT$|HOST$|BIND_ADDRESS$|NODE_TLS_REJECT_UNAUTHORIZED$)/u;

export function requireLabEnvironment(env: NodeJS.ProcessEnv): void {
  if (env.NODE_ENV === "production") throw new LabFault("LAB_AMBIENT_CONFIG");
  for (const name of Object.keys(env)) {
    if (name === "PG17_BINDIR") continue;
    if (name.startsWith("LATCHMAP_LAB_"))
      throw new LabFault("LAB_ENVIRONMENT_OVERRIDE");
    if (productionNames.test(name)) throw new LabFault("LAB_AMBIENT_CONFIG");
  }
}
