import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { arch, platform, release, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SettingsService } from "@simplewebauthn/server";
import { chromium } from "playwright";

const pins = {
  playwright: "1.64.1",
  "@simplewebauthn/browser": "14.0.0",
  "@simplewebauthn/server": "14.1.0",
  "nid-webauthn-emulator": "0.2.18",
};

let failure = "setup";
function run(lane: "native" | "software", executable: string) {
  failure = `${lane}:setup`;
  const scratch = mkdtempSync(join(tmpdir(), `latchmap-${lane}-`));
  try {
    const args =
      lane === "software" ? ["--permission", "--allow-fs-read=*"] : [];
    const file =
      lane === "native" ? "./webauthn-lane.ts" : "./webauthn-software.ts";
    const child = spawnSync(
      process.execPath,
      [...args, fileURLToPath(new URL(file, import.meta.url))],
      {
        cwd: scratch,
        env: {
          PATH: process.env.PATH,
          HOME: scratch,
          TMPDIR: scratch,
          LATCHMAP_CHROMIUM: executable,
        },
        stdio: ["ignore", "ignore", "ignore", "pipe"],
        encoding: "utf8",
        maxBuffer: 2048,
        timeout: 60000,
      },
    );
    const result = child.output[3];
    if (
      child.status !== 0 &&
      typeof result === "string" &&
      ["create", "verify-registration", "get", "verify-assertion"].includes(
        result,
      )
    ) {
      failure = `${lane}:${result}`;
    }
    assert(!child.error && child.status === 0 && typeof result === "string");
    const receipt: unknown = JSON.parse(result);
    assert(receipt && typeof receipt === "object");
    assert(
      "verifiedKeyAlgorithm" in receipt &&
        receipt.verifiedKeyAlgorithm === (lane === "native" ? -7 : -257) &&
        "registrationUV" in receipt &&
        receipt.registrationUV === true &&
        "assertionUV" in receipt &&
        receipt.assertionUV === true &&
        "signatureVerified" in receipt &&
        receipt.signatureVerified === true,
    );
    assert(
      "keyParameters" in receipt &&
        receipt.keyParameters &&
        typeof receipt.keyParameters === "object",
    );
    assert(
      "assertionMode" in receipt && receipt.assertionMode === "allowlisted",
    );
    const parameters = receipt.keyParameters;
    assert("type" in parameters);
    let keyParameters;
    if (lane === "native") {
      assert(
        parameters.type === "EC2" &&
          "curve" in parameters &&
          parameters.curve === "P-256",
      );
      keyParameters = { type: parameters.type, curve: parameters.curve };
    } else {
      assert(
        parameters.type === "RSA" &&
          "modulusBits" in parameters &&
          "exponent" in parameters,
      );
      const { modulusBits, exponent } = parameters;
      assert(
        typeof modulusBits === "number" &&
          Number.isSafeInteger(modulusBits) &&
          modulusBits >= 2048 &&
          modulusBits <= 0xffffffff,
      );
      assert(
        typeof exponent === "number" &&
          Number.isSafeInteger(exponent) &&
          exponent >= 3 &&
          exponent <= 0xffffffff &&
          exponent % 2 === 1,
      );
      keyParameters = { type: parameters.type, modulusBits, exponent };
    }
    const safe = {
      verifiedKeyAlgorithm: receipt.verifiedKeyAlgorithm,
      keyParameters,
      assertionMode: receipt.assertionMode,
      registrationUV: receipt.registrationUV,
      assertionUV: receipt.assertionUV,
      signatureVerified: receipt.signatureVerified,
    };
    if (lane === "software") return safe;
    assert(
      "chromiumVersion" in receipt &&
        receipt.chromiumVersion === "156.0.8078.4",
    );
    return { ...safe, chromiumVersion: receipt.chromiumVersion };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

try {
  // Resolve in the caller's cache before giving each child a private home.
  const executable = chromium.executablePath();
  assert(isAbsolute(executable));
  assert(process.versions.node === "26.14.0");
  const packages = Object.fromEntries(
    Object.entries(pins).map(([name, pin]) => {
      const path = findPackageJSON(name, import.meta.url);
      assert(path);
      const pkg: unknown = JSON.parse(readFileSync(path, "utf8"));
      assert(
        pkg &&
          typeof pkg === "object" &&
          "version" in pkg &&
          pkg.version === pin,
      );
      return [name, pkg.version];
    }),
  );
  const native = run("native", executable);
  const software = run("software", executable);
  console.log(
    JSON.stringify({
      node: process.versions.node,
      host: { platform: platform(), release: release(), arch: arch() },
      packages,
      nativeVirtualAuthenticator: native,
      softwareAuthenticator: software,
      mlDsa44: {
        serverRuntimeVerifyCapability: SettingsService.runtimeSupportsPQC(),
        browserCeremony: "untested",
      },
    }),
  );
} catch {
  console.error(JSON.stringify({ webauthnCompatibilityFailed: failure }));
  process.exitCode = 1;
}
