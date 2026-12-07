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
    "Try a passkey the lab still accepts. If you have none, ask the lab operator about recovery.",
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
  const { passkeys, canEnroll, canProve, replacement } = data;
  const content = [];
  if (notice) content.push(element("p", notice, replacement ? "message" : ""));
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
    } else if (replacement) {
      description = replacementActions(data, notice, content, controls);
    } else if (data.enrollment === "frozen") {
      description =
        "Use the passkey that signed you in. The lab cannot add passkeys during this incident.";
    } else if (passkeys.some(({ state }) => state === "active")) {
      description = "Use your first passkey the next time you sign in.";
    } else {
      description = help;
    }
  }
  const signInAgain =
    replacement?.reason === "sign_in_again" ||
    ((replacement?.kind === "open" || replacement?.kind === "pending_proof") &&
      !replacement.canAct);
  render(
    "Passkeys",
    description,
    ...content,
    actions(
      ...controls,
      signInAgain
        ? button("Sign out and sign in again", signOut)
        : signOutButton(),
    ),
  );
}

function replacementActions(data, notice, content, controls) {
  const replacement = data.replacement;
  const { kind, canAct, operation } = replacement;

  switch (kind) {
    case "held":
      if (replacement.reason === "sign_in_again") {
        return "Sign in again before adding a passkey.";
      }
      return "The lab cannot confirm that both passkeys can work separately. Keep your original passkey.";
    case "offer":
      if (supportsCreation) {
        controls.push(
          button("Add a passkey", () => replacementConsent(data, notice)),
        );
      } else {
        content.push(element("p", unsupported));
      }
      return replacement.control === "credential_rotation"
        ? "Replace one passkey without changing the sign-in rules. Your original passkey stays active."
        : "Add a passkey for the next sign-in rules. Your original passkey stays active.";
    case "open":
      if (canAct) {
        controls.push(
          button("Cancel setup attempt", () => cancelReplacement(operation)),
        );
      }
      return canAct
        ? "A setup attempt is open. Stop it in the lab before starting another. Your device may already have saved a passkey."
        : "Sign in again to manage the open setup attempt.";
    case "pending_proof":
      if (canAct && supportsRequest) {
        controls.push(
          button("Test the new passkey", () => replacementProof(data, notice)),
        );
      } else if (canAct) {
        content.push(element("p", unsupported));
      }
      return canAct
        ? "Your new passkey still needs its own sign-in test."
        : "Your new passkey still needs its own sign-in test. Sign in again before testing it.";
    case "proved":
      if (canAct) {
        controls.push(
          button("Review the old passkey", () =>
            retirementReview(data, notice),
          ),
        );
      } else {
        content.push(
          element(
            "p",
            replacement.canRetest
              ? "Sign in with the new passkey to review retirement. Test it again first if needed."
              : "Retirement needs a recent test and a fresh sign-in with the new passkey. Keep the original passkey until then.",
            "message",
          ),
        );
      }
      if (replacement.canRetest && supportsRequest) {
        controls.push(
          button("Test the new passkey again", () =>
            replacementProof(data, notice),
          ),
        );
      }
      return "Your new passkey is ready. The sign-in test did not retire the old passkey.";
    case "completed":
      return "Paper Mill no longer accepts the original passkey. It may still appear on your device.";
  }
}

function replacementConsent(data, notice) {
  const choices = element("fieldset");
  choices.append(element("legend", "Choose a test algorithm"));
  const start = button("Continue to browser", () => {
    const selected = choices.querySelector("input:checked");
    if (selected) {
      void runPasskey("migrations", {
        consent: true,
        target: Number(selected.value),
        request: window.crypto.randomUUID(),
      });
    }
  });
  start.disabled = true;
  for (const target of data.replacement.targets) {
    const label = element("label", "", "choice");
    const input = element("input");
    input.type = "radio";
    input.name = "replacement-target";
    input.value = String(target.id);
    label.append(input, target.label);
    choices.append(label);
  }
  choices.addEventListener("change", () => {
    start.disabled = !choices.querySelector("input:checked");
  });
  render(
    "Add a passkey",
    data.replacement.control === "credential_rotation"
      ? "This test replaces one passkey. The lab continues to accept the same algorithm."
      : "Adding a passkey for the next sign-in rules is optional.",
    element("p", "Your original passkey stays active.", "message"),
    element(
      "p",
      "Choose the option prepared separately for this lab. Cancel if your browser offers only the option you used for the original passkey.",
    ),
    choices,
    element(
      "p",
      "Your browser will ask to create the new passkey. You will test it separately.",
    ),
    actions(
      start,
      button("Do this later", () => account(data, notice), "secondary"),
      signOutButton(),
    ),
  );
}

function replacementProof(data, notice) {
  const retest = data.replacement.kind === "proved";
  render(
    retest ? "Test the new passkey again" : "Test the new passkey",
    retest
      ? "Run a fresh test before you review retirement."
      : "Your new passkey is saved. Test it now to make it ready for sign-in.",
    element(
      "p",
      retest
        ? "New passkey: Ready to sign in"
        : "New passkey: Needs a sign-in test",
      "message",
    ),
    element(
      "p",
      "Choose the new passkey when your browser asks. The original cannot pass this test.",
    ),
    actions(
      button("Continue to browser", () =>
        runPasskey("migrations/proof", {
          operation: data.replacement.operation,
        }),
      ),
      button("Back to passkeys", () => account(data, notice), "secondary"),
      signOutButton(),
    ),
  );
}

function replacementReady(data) {
  render(
    "Your new passkey is ready",
    "The lab recorded the proof. The original passkey stays active.",
    element("p", "New passkey: Ready to sign in", "message"),
    actions(
      button("Back to passkeys", () => account(data)),
      ...(data.replacement.canAct
        ? [
            button(
              "Review the old passkey",
              () => retirementReview(data),
              "secondary",
            ),
          ]
        : []),
      signOutButton(),
    ),
  );
}

function retirementReview(data, notice) {
  render(
    "Retire the original passkey?",
    "This passkey will stop working in the lab. It may still appear on your device.",
    element("p", "Selected passkey: Original passkey", "message"),
    actions(
      button("Keep old passkey", () => account(data, notice)),
      button(
        "Retire this passkey",
        () => retireReplacement(data.replacement.operation),
        "danger",
      ),
      signOutButton(),
    ),
  );
}

function retired() {
  render(
    "Original passkey retired",
    "Paper Mill no longer accepts this passkey. It may still appear on your device.",
    element(
      "p",
      "Sign in with the new passkey to see your passkeys.",
      "message",
    ),
    button("Back to sign-in", signIn),
  );
}

async function retireReplacement(operation) {
  checkingReplacement();
  let status;
  try {
    status = (
      await post(
        "/migrations/retire",
        { operation, confirm: true },
        csrfCookie(),
      )
    ).status;
  } catch {
    // Missing response is not evidence of retirement.
  }
  if (status === 200) {
    retired();
    return;
  }
  const uncertain = "The lab could not confirm retirement.";
  await refresh({
    privateSession: true,
    notice: status === 403 ? "The lab refused retirement." : uncertain,
    signedOut: () =>
      render(
        "Check retirement status",
        `${uncertain} Sign in to check the saved status.`,
        button("Back to sign-in", signIn),
      ),
    showAccount: (data, notice) => {
      const current = data.replacement;
      const sameAttempt = current?.operation === operation;
      if (sameAttempt && current.kind === "completed") {
        retired();
      } else if (status === 403 && sameAttempt && current.kind === "proved") {
        render(
          "The original passkey stays active",
          "The lab did not allow retirement. Keep both passkeys.",
          element("p", "Retirement refused.", "message refusal"),
          actions(
            button("Back to passkeys", () => account(data), "secondary"),
            signOutButton(),
          ),
        );
      } else {
        account(data, notice);
      }
    },
  });
}

async function cancelReplacement(operation) {
  checkingReplacement();
  try {
    await post("/migrations/cancel", { operation }, csrfCookie());
  } catch {
    // Check the saved status before offering another attempt.
  }
  await refresh({ notice: uncertainCreation, privateSession: true });
}

function checkingReplacement() {
  render(
    "Checking the last attempt",
    "Wait while the lab reads the saved status. It will not prompt your device again.",
    element("p", "Status: Checking with the lab", "message"),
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
  showAccount = account,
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
    showAccount(data, notice);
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
          void refresh({ signedOut, notice, privateSession, showAccount });
        }),
        ...(privateSession && csrfCookie() ? [signOutButton()] : []),
      ),
    );
  }
}

async function runPasskey(operation, optionsBody) {
  const login = operation === "authentication";
  const replacementCreate = operation === "migrations";
  const replacementProof = operation === "migrations/proof";
  const replacement = replacementCreate || replacementProof;
  const registration = operation === "registration" || replacementCreate;
  let migration = optionsBody?.operation;
  const controller = new AbortController();
  promptController = controller;
  const { signal } = controller;
  let signOutAfterCancel = false;
  let challenge;
  let proofReceipt;
  let askedToCreate = false;
  let sentFinish = false;
  let completed = false;
  let creationBlocked = "";

  function cancel(thenSignOut = false) {
    signOutAfterCancel = thenSignOut;
    controller.abort();
    if (replacement) checkingReplacement();
    else render("Checking lab status", "Wait while the lab checks the result.");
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
      optionsBody ?? (registration ? { consent: true } : {}),
      login ? undefined : csrfCookie(),
    );
    if (!response.ok) throw new Error();
    const {
      options,
      operation: issued,
      proofReceipt: issuedProof,
    } = await response.json();
    if (replacementCreate) migration = issued;
    if (replacementProof) proofReceipt = issuedProof;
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
    if (replacement) payload.operation = migration;
    if (replacement) checkingReplacement();
    else render("Checking lab status", "Wait while the lab checks the result.");
    sentFinish = true;
    completed = (
      await post(
        `/${operation}/finish`,
        payload,
        login ? challenge : csrfCookie(),
      )
    ).ok;
  } catch (error) {
    if (replacementCreate && error?.name === "InvalidStateError") {
      creationBlocked =
        "This option already has a passkey for this account. Use the separate lab option for another attempt.";
    } else if (replacementCreate && error?.name === "NotSupportedError") {
      creationBlocked =
        "This option cannot create the passkey the lab requires.";
    }
  } finally {
    promptController = undefined;
  }

  if (leaving) return;
  if (!sentFinish && !signal.aborted) {
    if (replacement) checkingReplacement();
    else render("Checking lab status", "Wait while the lab checks the result.");
  }
  const canCancel = replacementCreate
    ? migration !== undefined
    : challenge !== undefined;
  if (!sentFinish && canCancel) {
    let body = login ? {} : { challenge };
    if (replacementCreate) body = { operation: migration };
    if (replacementProof) body.operation = migration;
    try {
      await post(
        `/${operation}/cancel`,
        body,
        login ? challenge : csrfCookie(),
      );
    } catch {
      // Abandoned server options expire. Never reuse them.
    }
  }
  if (signOutAfterCancel && !replacement) {
    await signOut();
    return;
  }
  if (replacement) {
    const notice = completed
      ? ""
      : replacementCreate
        ? creationBlocked ||
          (askedToCreate ? uncertainCreation : "Setup did not finish.")
        : "The test did not confirm the new passkey.";
    await refresh({
      privateSession: true,
      notice,
      signedOut: signIn,
      showAccount: (data, message) => {
        const current = data.replacement;
        if (signOutAfterCancel) {
          void signOut();
        } else if (
          replacementProof &&
          sentFinish &&
          current?.operation === migration &&
          current.kind === "proved" &&
          (completed ||
            (proofReceipt !== undefined &&
              current.proofReceipt === proofReceipt))
        ) {
          replacementReady(data);
        } else {
          const savedNewPasskey =
            replacementCreate &&
            data.replacement?.kind === "pending_proof" &&
            data.replacement.operation === migration;
          account(data, savedNewPasskey ? "" : message);
        }
      },
    });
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
