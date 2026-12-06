export class CliFault extends Error {
  readonly exitCode: 2 | 3 | 130;
  readonly code: string;

  readonly path: string;
  constructor(exitCode: 2 | 3 | 130, code: string, path = "") {
    super(code);
    this.name = "CliFault";
    this.exitCode = exitCode;
    this.code = code;
    this.path = path;
  }
}
