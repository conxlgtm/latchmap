/** Inert source for both the offline exercise and the installed examples. */
export const doctorExamples = {
  before: {
    ts: `import { betterAuth } from "better-auth";
import { passkey as pk } from "@better-auth/passkey";

// Synthetic server example for static inspection.
export const auth = betterAuth({ plugins: [pk()] });
`,
    sql: `-- Example schema without records.
CREATE TABLE passkey (
  id text PRIMARY KEY,
  "userId" text NOT NULL,
  "credentialID" text NOT NULL,
  counter bigint NOT NULL,
  last_used_at timestamptz
);

CREATE TABLE login_event (
  account_ref text NOT NULL,
  occurred_at timestamptz NOT NULL,
  outcome text NOT NULL
);
`,
  },
  after: {
    ts: `import { betterAuth } from "better-auth";
import { passkey as pk } from "@better-auth/passkey";

// Synthetic example. Both reads discard their values.
// They do not retain data, create a session, or prove a durable event exists.
export const auth = betterAuth({
  plugins: [
    pk({
      authentication: {
        afterVerification: async ({ verification }) => {
          void verification.authenticationInfo.credentialID;
          void verification.authenticationInfo.userVerified;
        },
      },
    }),
  ],
});
`,
    sql: `-- These columns can hold a scoped event. No rows are included.
CREATE TABLE passkey (
  id text PRIMARY KEY,
  "userId" text NOT NULL,
  "credentialID" text NOT NULL,
  counter bigint NOT NULL,
  last_used_at timestamptz,
  cose_alg integer
);

CREATE TABLE login_event (
  account_ref text NOT NULL,
  credential_ref text NOT NULL,
  rp_ref text NOT NULL,
  environment_ref text NOT NULL,
  occurred_at timestamptz NOT NULL,
  outcome text NOT NULL,
  user_verified boolean
);
`,
  },
} as const;
