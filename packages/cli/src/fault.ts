export class CliFault extends Error {
  readonly exitCode: 2 | 3 | 130;
  readonly code: string;

  constructor(exitCode: 2 | 3 | 130, code: string) {
    super(code);
    this.name = "CliFault";
    this.exitCode = exitCode;
    this.code = code;
  }
}
