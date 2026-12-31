# Can my server tell which passkey signed in?

Start with the [two synthetic examples](doctor.md#try-the-offline-example). To see exactly what the updated handler reads, [select a trusted local launcher](doctor.md#use-my-own-files) and run the detailed view in the same shell.

```sh
"${LATCHMAP_CLI:?Select the trusted installed launcher}" doctor --example after --format terminal --detail
```

Look at `server-passkey`, `auth-hook`, `credential-use` and `uv-use`. All four say **Found** (`present` in JSON). The callback reads two fields with `void` and discards both values. It saves nothing. This is a useful place to start tracing a sign-in.

For your own app, [prepare a private server copy](doctor.md#check-my-implementation). From that folder, run `"${LATCHMAP_CLI:?Select the trusted installed launcher}" doctor --source auth=auth.ts --profile better-auth --format terminal`. The profile adds guidance. Generic mode recognizes the same syntax. Add `--source db=auth.sql` to include a private copy of table declarations.

## Better Auth

The example uses a server plugin. These two imports and the top-level configuration belong in the same selected file.

```ts
import { betterAuth } from "better-auth";
import { passkey as pk } from "@better-auth/passkey";

export const auth = betterAuth({
  plugins: [
    pk({
      authentication: {
        afterVerification({ verification: result }) {
          void result.authenticationInfo.credentialID;
          void result.authenticationInfo.userVerified;
        },
      },
    }),
  ],
});
```

Doctor recognizes named imports, including renamed imports, and a direct plugin call in a literal `plugins` array. An inline method, arrow or function can take `{ verification }`, a renamed binding as above or a single parameter such as `event`. With that parameter the chain starts at `event.verification`.

- A server with an empty or missing plugin list cannot use another server’s passkey evidence. Select one app at a time.
- With `pk()` alone, Doctor finds the plugin. The hook says **Not seen**. There is no callback body to check.
- An empty authentication hook counts as a declaration. Both field references say **Not seen**.
- With `pk({ ...options })`, Doctor still finds the plugin. It cannot tell whether the spread supplies a hook.
- A registration hook runs when adding a passkey. A browser plugin handles client interactions. Neither answers the sign-in question.

## SimpleWebAuthn

A direct server verifier call also satisfies `server-passkey`. The Better Auth hook check does not apply. Doctor looks for direct reads from a local `const` initialized with the awaited call.

```ts
import { verifyAuthenticationResponse as verify } from "@simplewebauthn/server";

const result = await verify(options);
if (result.verified) {
  void result.authenticationInfo.credentialID;
  void result.authenticationInfo.userVerified;
}
```

This excerpt assumes the app supplies its verifier options. Removing the `if` would leave both source findings unchanged. Check the success branch yourself. A client-supplied `response.id`, a user verification (UV) preference and a registration result answer different questions.

## Where does inspection stop?

Doctor parses the selected text in memory. It does not run code, follow imports, load project settings or determine installed versions. A barrel export, namespace import or type-only import cannot establish a server call. Resolve wrappers and cross-file aliases by inspecting the implementation yourself. [Check each handler separately in CI](doctor.md#catch-a-regression-in-ci). If there are two in one file, finding the first does not guarantee that Doctor recognized the second.

Each call has its own result. An inner parameter with the same name cannot supply a read for the outer callback. Computed keys, duplicate options, spreads, mutable result bindings and indirect reads can leave checks unknown. A parser error or an `await` in a synchronous function leaves the file's source checks unknown. A bracket access can hide a write to a result field. Doctor checks such writes for ambiguity but only credits direct dot reads. A direct reference can occur in unreachable code. Doctor does not check control flow, track general object mutation or prove that a value reaches storage.

## Which framework behavior matters?

Source review on 2026-12-31 covered these versions. Check your deployed code before relying on the same behavior.

| Reference | What to verify in your app |
| --- | --- |
| Better Auth passkey 1.7.32 [route](https://github.com/better-auth/better-auth/blob/v1.7.32/packages/passkey/src/routes.ts#L1011-L1085) and [callback types](https://github.com/better-auth/better-auth/blob/v1.7.32/packages/passkey/src/types.ts#L67-L107) | The authentication hook follows successful verification. The counter update, session creation and response still follow it. A later error can prevent sign-in. |
| Better Auth 1.7.32 [model](https://github.com/better-auth/better-auth/blob/v1.7.32/packages/passkey/src/schema.ts) and [dependencies](https://github.com/better-auth/better-auth/blob/v1.7.32/packages/passkey/package.json#L60-L63) | The default model links a user and credential and includes a counter. It has no separate algorithm column or event history. Apps can add their own storage. The server verifier dependency is a range, `^13.3.2`. |
| SimpleWebAuthn [13.3.2](https://github.com/MasterKale/SimpleWebAuthn/blob/v13.3.2/packages/server/src/authentication/verifyAuthenticationResponse.ts#L242-L260) and [14.2.0](https://github.com/MasterKale/SimpleWebAuthn/blob/v14.2.0/packages/server/src/authentication/verifyAuthenticationResponse.ts#L263-L281) | The verifier can return a credential ID and UV flag even when `verified` is false. Both versions expose the direct reads shown above. |

## How can I check what survives a sign-in?

Decide whether you need an assertion result, a completed sign-in or both. In an isolated test, use one synthetic account with two passkeys. Sign in with each in turn. Check that the saved outcome points to the right credential through an approved internal reference, with the correct account, relying party, environment and time. Keep missing UV distinct from false.

Then test rejected verification and a session failure after verification. Check which records survive a rollback. Neither case should appear as a completed sign-in. Keep raw identifiers, response objects, keys, tokens and sessions out of logs. Confirm how far back the records go before using them for a migration.
