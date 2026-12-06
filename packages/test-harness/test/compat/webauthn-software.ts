import { COSEALG } from "@simplewebauthn/server/helpers";
import { AuthenticatorEmulator, WebAuthnEmulator } from "nid-webauthn-emulator";
import { exercise, runLane, type Client } from "./webauthn-ceremony.ts";

await runLane((origin) => {
  const emulator = new WebAuthnEmulator(
    new AuthenticatorEmulator({
      algorithmIdentifiers: ["RS256"],
      verifications: { userPresent: true, userVerified: true },
    }),
  );
  const client: Client = {
    create: emulator.createJSON.bind(emulator, origin),
    get: emulator.getJSON.bind(emulator, origin),
  };
  return exercise(client, origin, COSEALG.RS256);
});
