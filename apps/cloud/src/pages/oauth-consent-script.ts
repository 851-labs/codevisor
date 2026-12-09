export const consentScript = `
const oauthQuery = location.search.slice(1);
const allow = document.getElementById("consent-allow");
const deny = document.getElementById("consent-deny");
const error = document.getElementById("consent-error");
const buttons = [allow, deny].filter(Boolean);

const decide = async (accept, button) => {
  for (const each of buttons) each.disabled = true;
  button.classList.add("is-loading");
  error.hidden = true;
  try {
    const response = await fetch("/api/auth/oauth2/consent", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ accept, oauth_query: oauthQuery })
    });
    const body = await response.json().catch(() => ({}));
    const next = body.url ?? body.redirect_uri;
    if (!response.ok || typeof next !== "string") throw new Error(body.error_description ?? body.message ?? "");
    location.href = next;
  } catch (cause) {
    error.textContent = cause.message || "That didn’t work. Start the sign-in again from the app.";
    error.hidden = false;
    for (const each of buttons) each.disabled = false;
    button.classList.remove("is-loading");
  }
};

allow?.addEventListener("click", () => decide(true, allow));
deny?.addEventListener("click", () => decide(false, deny));
`
