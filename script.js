/* ==========================================================
   Smaragd Medien – Event-Landingpage
   ========================================================== */

/* ----------------------------------------------------------
   KONFIGURATION – nur hier anpassen
   ---------------------------------------------------------- */
const CONFIG = {
  // Eine einzige URL, an die die Anmeldung per POST gesendet wird.
  // Beispiele:
  //   Formspree:          https://formspree.io/f/xxxxxxx
  //   Make/Zapier/n8n:    https://hook.eu1.make.com/xxxxxxx
  //   Google Apps Script: https://script.google.com/macros/s/xxxxxxx/exec
  //   Eigenes Backend:    https://api.smaragdmedia.tv/rsvp
  ENDPOINT_URL: "",

  // "json" -> application/json (Formspree, Webhooks, eigenes Backend)
  // "form" -> application/x-www-form-urlencoded (empfohlen für Google Apps Script)
  FORMAT: "json",

  // Kennung des Events, wird mitgesendet (hilfreich bei mehreren Events)
  EVENT_ID: "event-2027-03-15",

  // YouTube-Video-/Livestream-ID (der Teil nach "watch?v=")
  YOUTUBE_VIDEO_ID: "VIDEO_ID",
};

// Pro Seite überschreibbar über Attribute am <body>, z. B.
//   <body data-event-id="management-2027" data-youtube-id="abc123">
(function applyPageOverrides() {
  const d = document.body.dataset;
  if (d.eventId) CONFIG.EVENT_ID = d.eventId;
  if (d.youtubeId) CONFIG.YOUTUBE_VIDEO_ID = d.youtubeId;
  if (d.endpoint) CONFIG.ENDPOINT_URL = d.endpoint;
})();

/* ----------------------------------------------------------
   Anmeldung
   ---------------------------------------------------------- */
(function initRsvp() {
  const form = document.getElementById("rsvp-form");
  if (!form) return;

  const btn = document.getElementById("submit-btn");
  const status = document.getElementById("form-status");
  const success = document.getElementById("rsvp-success");
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  function showError(field, show) {
    const msg = form.querySelector(`[data-error-for="${field}"]`);
    if (msg) msg.hidden = !show;
    const input = form.elements[field];
    if (input && input.setAttribute && !(input instanceof RadioNodeList)) {
      input.setAttribute("aria-invalid", show ? "true" : "false");
    }
  }

  function validate() {
    const attending = form.elements.attending.value;
    const email = form.elements.email.value.trim();
    const privacy = form.elements.privacy.checked;

    const errors = {
      attending: !attending,
      email: !EMAIL_RE.test(email),
      privacy: !privacy,
    };
    Object.entries(errors).forEach(([k, v]) => showError(k, v));

    const first = Object.keys(errors).find((k) => errors[k]);
    if (first) {
      const el = first === "attending" ? form.querySelector("#att-yes") : form.elements[first];
      el.focus();
      return false;
    }
    return true;
  }

  // Fehler zurücksetzen, sobald der Nutzer korrigiert
  form.addEventListener("change", (e) => {
    if (e.target.name === "attending") showError("attending", false);
    if (e.target.name === "privacy") showError("privacy", !e.target.checked);
  });
  form.elements.email.addEventListener("blur", (e) => {
    if (e.target.value) showError("email", !EMAIL_RE.test(e.target.value.trim()));
  });

  async function send(payload) {
    if (!CONFIG.ENDPOINT_URL) {
      throw new Error("Keine ENDPOINT_URL in script.js konfiguriert.");
    }

    const isJson = CONFIG.FORMAT === "json";
    const res = await fetch(CONFIG.ENDPOINT_URL, {
      method: "POST",
      headers: isJson
        ? { "Content-Type": "application/json", Accept: "application/json" }
        : { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: isJson ? JSON.stringify(payload) : new URLSearchParams(payload).toString(),
    });

    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res;
  }

  function setLoading(on) {
    btn.disabled = on;
    btn.classList.toggle("is-loading", on);
    btn.querySelector(".btn-label").textContent = on ? "Wird gesendet …" : "Rückmeldung absenden";
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    status.textContent = "";
    status.className = "form-status";

    if (!validate()) return;

    const attending = form.elements.attending.value === "yes";

    // Honeypot gefüllt -> Bot. Erfolg vortäuschen, nichts senden.
    if (form.elements.website.value) {
      showSuccess(attending);
      return;
    }

    const payload = {
      event: CONFIG.EVENT_ID,
      attending: attending ? "ja" : "nein",
      email: form.elements.email.value.trim(),
      name: form.elements.name.value.trim(),
      privacy_consent: "ja",
      submitted_at: new Date().toISOString(),
    };

    setLoading(true);
    try {
      await send(payload);
      form.reset();
      showSuccess(attending);
    } catch (err) {
      console.error("[RSVP]", err);
      status.textContent =
        "Das hat leider nicht geklappt. Bitte versuchen Sie es in einem Moment erneut.";
      status.classList.add("error");
    } finally {
      setLoading(false);
    }
  });

  function showSuccess(attending) {
    document.getElementById("success-title").textContent = attending
      ? "Vielen Dank für Ihre Zusage!"
      : "Vielen Dank für Ihre Rückmeldung!";
    document.getElementById("success-text").textContent = attending
      ? "Wir freuen uns auf Sie. Den Livestream finden Sie weiter unten auf dieser Seite."
      : "Schade, dass Sie nicht dabei sein können. Den Livestream können Sie trotzdem hier verfolgen.";
    form.hidden = true;
    success.hidden = false;
    success.focus();
  }
})();

/* ----------------------------------------------------------
   Livestream – DSGVO Zwei-Klick-Lösung
   Vor dem Klick wird keinerlei Verbindung zu YouTube/Google aufgebaut.
   ---------------------------------------------------------- */
(function initVideo() {
  const btn = document.getElementById("load-stream");
  const container = document.getElementById("video");
  if (!btn || !container) return;

  btn.addEventListener("click", () => {
    const id = encodeURIComponent(CONFIG.YOUTUBE_VIDEO_ID);
    const params = new URLSearchParams({ rel: "0", autoplay: "1", modestbranding: "1", playsinline: "1" });

    const iframe = document.createElement("iframe");
    iframe.src = `https://www.youtube-nocookie.com/embed/${id}?${params}`;
    iframe.title = "Livestream";
    iframe.allow = "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share";
    iframe.allowFullscreen = true;
    iframe.referrerPolicy = "strict-origin-when-cross-origin";

    container.replaceChildren(iframe);
    iframe.focus();
  });
})();

/* Jahr im Footer */
document.getElementById("year").textContent = new Date().getFullYear();
