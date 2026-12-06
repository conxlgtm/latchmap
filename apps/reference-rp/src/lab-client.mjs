/* global AbortController, document, fetch, history, location, navigator, window */

const heading = document.querySelector("h1");
const view = document.querySelector("#view");
const setup = location.pathname === "/setup";
const signInHeading = "Sign in to Paper Mill";
const help = "Ask the lab operator for help if you cannot sign in.";
const uncertainCreation =
  "Your browser or device may have saved a passkey even if the lab does not list it.";
const pk = window.PublicKeyCredential;
const supportsRequest =
  typeof navigator.credentials?.get === "function" &&
  typeof pk?.parseRequestOptionsFromJSON === "function" &&
  typeof pk.prototype.toJSON === "function";
const supportsCreation =
  supportsRequest &&
  typeof navigator.credentials?.create === "function" &&
  typeof pk.parseCreationOptionsFromJSON === "function";
const unsupported =
  "This browser does not support the passkey features this lab needs.";
let leaving = false;
let promptController;

function element(tag, text = "", className = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label, action, className) {
  const node = element("button", label, className);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

function actions(...buttons) {
  const group = element("div", "", "actions");
  group.append(...buttons);
  return group;
}

function render(title, description, ...content) {
  if (leaving) return;
  document.title = `${title} | LatchMap`;
  heading.textContent = title;
  view.replaceChildren(element("p", description), ...content);
  heading.focus();
}

function csrfCookie() {
  const prefix = "__Host-latchmap_csrf=";
  return document.cookie
    .split(/;\s*/)
    .find((part) => part.startsWith(prefix))
    ?.slice(prefix.length);
}

function read(path) {
  return fetch(path, {
    mode: "same-origin",
    redirect: "error",
    cache: "no-store",
  });
}

function post(path, body, csrf) {
  const headers = { "Content-Type": "application/json" };
  if (csrf !== undefined) headers["X-Latchmap-Csrf"] = csrf;
  return fetch(path, {
    method: "POST",
    mode: "same-origin",
    redirect: "error",
    headers,
    body: JSON.stringify(body),
  });
}

function signIn() {
  const start = button("Sign in with a passkey", () =>
    runPasskey("authentication"),
  );
  start.disabled = !supportsRequest;
  render(
    signInHeading,
    "Use only a synthetic test account in this local lab.",
    start,
    ...(supportsRequest ? [] : [element("p", unsupported)]),
  );
}

function signInFailed() {
  render(
    "Sign-in did not finish",
    `Try signing in again. ${help}`,
    button("Back to sign-in", signIn),
  );
}

function setupForm(notice = "") {
  const form = element("form");
  form.method = "post";
  const label = element("label", "Operator code", "label");
  label.htmlFor = "code";
  const code = element("input");
  code.id = "code";
  code.type = "password";
  code.autocomplete = "off";
  code.required = true;
  const submit = element("button", "Open setup");
  submit.type = "submit";
  form.append(label, code, submit);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const redemption = post("/bootstrap/redeem", { code: code.value });
    code.value = "";
    render(
      "Checking your code",
      "Wait while the lab checks your operator code.",
    );
    let accepted = false;
    try {
      accepted = (await redemption).ok;
    } catch {
      // Check the session even if the redemption response did not arrive.
    }
    await refresh({
      signedOut: () =>
        setupForm(accepted ? help : `The code did not open setup. ${help}`),
    });
  });
  render(
    "Set up Paper Mill",
    "Enter the code from the lab operator. Use a disposable browser profile.",
    ...(notice ? [element("p", notice)] : []),
    form,
  );
}

function signOutButton(action = signOut) {
  return button("Sign out", action, "secondary");
}

async function signOut() {
  render("Signing out", "Wait while the lab checks your session.");
  try {
    if ((await post("/logout", {}, csrfCookie())).ok) {
      history.replaceState(null, "", "/");
      signIn();
      return;
    }
  } catch {
    // A lost response does not tell us whether the session ended.
  }
  await refresh({
    signedOut: () => {
      history.replaceState(null, "", "/");
      signIn();
    },
    notice:
      "The lab could not confirm sign-out. Check your session before leaving.",
  });
}

let utc;
function proofTime(value) {
  if (value === null) return "No successful test yet";
  utc ??= new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    dateStyle: "medium",
    timeStyle: "short",
    hourCycle: "h23",
  });
  const time = element("time", utc.format(new Date(value)));
  time.dateTime = value;
  return time;
}

function passkeyTable(passkeys) {
  const table = element("table");
  table.setAttribute("role", "table");
  table.createCaption().textContent = "Passkey status";
  const head = table.createTHead().insertRow();
  const columns = ["Passkey", "Status", "Last successful test (UTC)"];
  for (const column of columns) {
    const header = element("th", column);
    header.scope = "col";
    head.append(header);
  }
  const body = table.createTBody();
  body.setAttribute("role", "rowgroup");
  const states = {
    pending: "Needs a sign-in test",
    active: "Ready to sign in",
    quarantined: "Unavailable for sign-in",
    retired: "Retired",
  };
  for (const passkey of passkeys) {
    const row = body.insertRow();
    row.setAttribute("role", "row");
    const label = element("th", passkey.label);
    label.scope = "row";
    label.setAttribute("role", "rowheader");
    row.append(label);
    const values = [states[passkey.state], proofTime(passkey.lastProof)];
    for (let i = 0; i < values.length; i++) {
      const cell = row.insertCell();
      cell.setAttribute("role", "cell");
      const prefix = element("strong", `${columns[i + 1]}: `, "cell-label");
      prefix.setAttribute("aria-hidden", "true");
      cell.append(prefix, values[i]);
    }
  }
  return table;
}

function account(data, notice) {
  const { passkeys, canEnroll, canProve } = data;
  const content = [];
  if (notice) content.push(element("p", notice));
  const controls = [];
  let description;
  if (passkeys.length === 0) {
    description = "This test account has no passkeys.";
    content.push(element("p", "Passkeys: None saved", "label"));
    if (canEnroll && supportsCreation) {
      controls.push(
        button("Set up your first passkey", () => consent(data, notice)),
      );
    } else {
      content.push(element("p", canEnroll ? unsupported : help));
    }
  } else {
    content.push(passkeyTable(passkeys));
    if (canProve) {
      description = "Test your first passkey to finish setup.";
      if (supportsRequest) {
        controls.push(
          button("Test the new passkey", () => runPasskey("proof")),
        );
      } else {
        content.push(element("p", unsupported));
      }
    } else if (passkeys.some(({ state }) => state === "active")) {
      description = "Use your first passkey the next time you sign in.";
    } else {
      description = help;
    }
  }
  render(
    "Passkeys",
    description,
    ...content,
    actions(...controls, signOutButton()),
  );
}

function consent(data, notice) {
  render(
    "Set up your first passkey",
    "Create a passkey for Paper Mill. Then test it before you use it to sign in.",
    element(
      "p",
      "You do not need an existing passkey for this first setup. Your browser will ask to create one.",
    ),
    actions(
      button("Continue to browser", () => runPasskey("registration")),
      button("Do this later", () => account(data, notice), "secondary"),
      signOutButton(),
    ),
  );
}

async function refresh({
  signedOut = setup ? setupForm : signIn,
  notice = "",
  privateSession = false,
} = {}) {
  try {
    const session = await read("/session");
    if (session.status === 403) {
      signedOut();
      return;
    }
    if (!session.ok) throw new Error();
    const response = await read("/credentials");
    if (response.status === 403) {
      signedOut();
      return;
    }
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (leaving) return;
    if (location.pathname === "/setup") history.replaceState(null, "", "/");
    account(data, notice);
  } catch {
    render(
      "Could not check lab status",
      notice ? `${notice} ${help}` : help,
      actions(
        button("Check status", () => {
          render(
            "Checking lab status",
            "Wait while the lab checks your session.",
          );
          void refresh({ signedOut, notice, privateSession });
        }),
        ...(privateSession && csrfCookie() ? [signOutButton()] : []),
      ),
    );
  }
}

async function runPasskey(operation) {
  const login = operation === "authentication";
  const registration = operation === "registration";
  const controller = new AbortController();
  promptController = controller;
  const { signal } = controller;
  let signOutAfterCancel = false;
  let challenge;
  let askedToCreate = false;
  let sentFinish = false;
  let completed = false;

  function cancel(thenSignOut = false) {
    signOutAfterCancel = thenSignOut;
    controller.abort();
    render("Checking lab status", "Wait while the lab checks the result.");
  }

  render(
    login ? "Waiting for sign-in" : "Waiting for your browser",
    login
      ? "Follow the sign-in prompt from your browser or device."
      : "Follow the prompt from your browser or device. Keep this page open while the lab checks the result.",
    actions(
      button(
        login ? "Cancel sign-in" : "Cancel attempt",
        () => cancel(),
        "secondary",
      ),
      ...(login ? [] : [signOutButton(() => cancel(true))]),
    ),
  );

  try {
    // Let options settle after cancel so an issued challenge can be cancelled.
    const response = await post(
      `/${operation}/options`,
      registration ? { consent: true } : {},
      login ? undefined : csrfCookie(),
    );
    if (!response.ok) throw new Error();
    const { options } = await response.json();
    challenge = options.challenge;
    signal.throwIfAborted();

    let credential;
    if (registration) {
      const publicKey = pk.parseCreationOptionsFromJSON(options);
      askedToCreate = true;
      credential = await navigator.credentials.create({ publicKey, signal });
    } else {
      const publicKey = pk.parseRequestOptionsFromJSON(options);
      credential = await navigator.credentials.get({ publicKey, signal });
    }
    signal.throwIfAborted();
    if (!credential) throw new Error();
    const payload = { credential: credential.toJSON() };
    render("Checking lab status", "Wait while the lab checks the result.");
    sentFinish = true;
    completed = (
      await post(
        `/${operation}/finish`,
        payload,
        login ? challenge : csrfCookie(),
      )
    ).ok;
  } catch {
    // Do not show browser or protocol details. Read current state instead.
  } finally {
    promptController = undefined;
  }

  if (leaving) return;
  if (!sentFinish && !signal.aborted) {
    render("Checking lab status", "Wait while the lab checks the result.");
  }
  if (!sentFinish && challenge !== undefined) {
    try {
      await post(
        `/${operation}/cancel`,
        login ? {} : { challenge },
        login ? challenge : csrfCookie(),
      );
    } catch {
      // Abandoned server options expire. Never reuse them.
    }
  }
  if (signOutAfterCancel) {
    await signOut();
    return;
  }
  const notice =
    completed || login
      ? ""
      : askedToCreate
        ? uncertainCreation
        : signal.aborted
          ? "The attempt stopped."
          : "The passkey request did not finish. Try again or ask the lab operator for help.";
  await refresh({
    signedOut: login
      ? signal.aborted
        ? signIn
        : signInFailed
      : () =>
          render(
            "Setup session ended",
            notice ? `${notice} ${help}` : help,
            button("Back to sign-in", () => {
              history.replaceState(null, "", "/");
              signIn();
            }),
          ),
    notice,
    privateSession: !login,
  });
}

window.addEventListener("pagehide", () => {
  leaving = true;
  promptController?.abort();
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});

void refresh();
