"use strict";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

async function api(path, { method = "GET", body } = {}) {
  const write = method !== "GET";
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: write ? { "Content-Type": "application/json" } : {},
    body: write ? JSON.stringify(body ?? {}) : undefined,
  });
  let data = null;
  if (res.status !== 204) {
    try { data = await res.json(); } catch { /* keine JSON-Antwort */ }
  }
  return { ok: res.ok, status: res.status, data: data || {} };
}

function showErrors(form, errors = {}) {
  $$("[data-error]", form).forEach((el) => {
    const key = el.dataset.error;
    el.textContent = errors[key] || "";
    const input = form.elements[key];
    if (input && !(input instanceof RadioNodeList)) {
      input.setAttribute("aria-invalid", errors[key] ? "true" : "false");
    }
  });
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function readEntry(form) {
  return {
    attending: form.elements.attending.value,
    name: form.elements.name.value.trim(),
    email: form.elements.email.value.trim(),
  };
}

function validateEntry(v) {
  const e = {};
  if (!v.attending) e.attending = "Bitte wählen Sie eine Option.";
  if (v.name.length < 2) e.name = "Bitte geben Sie Ihren Vor- und Nachnamen ein.";
  if (!EMAIL_RE.test(v.email)) e.email = "Bitte geben Sie eine gültige E-Mail-Adresse ein.";
  return e;
}

function focusFirstError(form, errors) {
  const key = Object.keys(errors)[0];
  if (!key) return;
  const el = form.elements[key];
  (el instanceof RadioNodeList ? el[0] : el)?.focus();
}

/* ================= Teilnahmebestätigung ================= */
(function rsvp() {
  const form = $("#rsvp-form");
  const msg = $("#rsvp-message");
  const done = $("#rsvp-done");

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    msg.textContent = "";

    const value = readEntry(form);
    const errors = validateEntry(value);
    if (!form.elements.privacy.checked) errors.privacy = "Bitte bestätigen Sie den Datenschutzhinweis.";
    showErrors(form, errors);
    if (Object.keys(errors).length) return focusFirstError(form, errors);

    const btn = $("button[type=submit]", form);
    btn.disabled = true;
    try {
      const res = await api("/api/rsvp", {
        method: "POST",
        body: { ...value, privacy: true, website: form.elements.website.value },
      });
      if (res.ok) {
        const yes = value.attending === "yes";
        $("#rsvp-done-title").textContent = yes ? "Vielen Dank für Ihre Zusage." : "Vielen Dank für Ihre Rückmeldung.";
        $("#rsvp-done-text").textContent = res.data.updated
          ? "Ihre bisherige Angabe wurde aktualisiert."
          : yes
            ? "Ihre Teilnahme wurde gespeichert."
            : "Ihre Absage wurde gespeichert.";
        form.classList.add("hidden");
        done.classList.remove("hidden");
        done.focus();
      } else if (res.data.errors) {
        showErrors(form, res.data.errors);
        focusFirstError(form, res.data.errors);
      } else {
        msg.textContent = res.data.error || "Das Absenden ist fehlgeschlagen. Bitte versuchen Sie es erneut.";
      }
    } catch {
      msg.textContent = "Keine Verbindung. Bitte versuchen Sie es erneut.";
    } finally {
      btn.disabled = false;
    }
  });
})();

/* ================= Admin ================= */
(function admin() {
  // Der Admin-Bereich ist nur unter /management/login erreichbar – auf der öffentlichen Seite gibt es keinen Zugang.
  if (!/^\/management\/login\/?$/.test(location.pathname)) return;

  const publicView = $("#public-view");
  const loginView = $("#login-view");
  const adminView = $("#admin-view");
  const logoutBtn = $("#admin-logout");

  const loginForm = $("#login-form");
  const entryDialog = $("#entry-dialog");
  const entryForm = $("#entry-form");
  const confirmDialog = $("#confirm-dialog");

  const state = { entries: [], filter: "all", search: "", editingId: null };

  const fmt = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short" });

  $$("[data-close]").forEach((b) => b.addEventListener("click", () => b.closest("dialog").close()));

  publicView.classList.add("hidden");

  function setMode(isAdmin) {
    loginView.classList.toggle("hidden", isAdmin);
    adminView.classList.toggle("hidden", !isAdmin);
    logoutBtn.classList.toggle("hidden", !isAdmin);
    document.title = isAdmin ? "Teilnehmerliste – Admin" : "Admin-Anmeldung";
  }

  function showLogin() {
    setMode(false);
    $("#login-message").textContent = "";
    loginForm.reset();
    loginForm.elements.username.focus();
  }

  async function enterAdmin() {
    setMode(true);
    await Promise.all([load(), loadStream()]);
  }

  function handleUnauthorized(res) {
    if (res.status === 401) {
      showLogin();
      $("#login-message").textContent = "Sitzung abgelaufen. Bitte erneut anmelden.";
      return true;
    }
    return false;
  }

  /* --- Login --- */
  loginForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const msg = $("#login-message");
    msg.textContent = "";
    const btn = $("button[type=submit]", loginForm);
    btn.disabled = true;
    try {
      const res = await api("/api/admin/login", {
        method: "POST",
        body: { username: loginForm.elements.username.value, password: loginForm.elements.password.value },
      });
      if (res.ok) {
        loginForm.reset();
        await enterAdmin();
      } else {
        msg.textContent = res.data.error || "Anmeldung fehlgeschlagen.";
        loginForm.elements.password.select();
      }
    } catch {
      msg.textContent = "Keine Verbindung zum Server.";
    } finally {
      btn.disabled = false;
    }
  });

  logoutBtn.addEventListener("click", async () => {
    await api("/api/admin/logout", { method: "POST" });
    state.entries = [];
    $("#rows").replaceChildren();
    showLogin();
  });

  /* --- Daten --- */
  async function load() {
    const res = await api("/api/admin/rsvps");
    if (handleUnauthorized(res)) return;
    state.entries = Array.isArray(res.data) ? res.data : [];
    render();
  }

  function render() {
    const all = state.entries;
    const yes = all.filter((e) => e.attending).length;
    $("#count-all").textContent = all.length;
    $("#count-yes").textContent = yes;
    $("#count-no").textContent = all.length - yes;

    const term = state.search.toLowerCase();
    const rows = all.filter((e) => {
      if (state.filter === "yes" && !e.attending) return false;
      if (state.filter === "no" && e.attending) return false;
      if (term && ![e.name, e.email, e.placement, e.misc1, e.misc2].some((v) => (v || "").toLowerCase().includes(term))) return false;
      return true;
    });

    const tbody = $("#rows");
    tbody.replaceChildren(...rows.map(rowEl));
    $("#empty").classList.toggle("hidden", rows.length > 0);
    $("#empty").textContent = all.length ? "Keine passenden Einträge." : "Noch keine Einträge.";
  }

  function td(text, cls) {
    const el = document.createElement("td");
    if (cls) el.className = cls;
    if (text instanceof Node) el.append(text);
    else el.textContent = text;
    return el;
  }

  function rowEl(e) {
    const tr = document.createElement("tr");
    const badge = document.createElement("span");
    badge.className = `badge ${e.attending ? "yes" : "no"}`;
    badge.textContent = e.attending ? "Ja" : "Nein";

    const actions = document.createElement("td");
    actions.className = "actions";
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "btn sm";
    edit.textContent = "Bearbeiten";
    edit.addEventListener("click", () => openEntry(e));
    const del = document.createElement("button");
    del.type = "button";
    del.className = "btn sm";
    del.textContent = "Löschen";
    del.addEventListener("click", () => confirmDelete(e));
    actions.append(edit, del);

    const time = td(fmt.format(new Date(e.createdAt)), "time");
    time.title = e.updatedAt !== e.createdAt ? `Geändert: ${fmt.format(new Date(e.updatedAt))}` : "";

    const orgText = (label, text) => {
      const cell = td(text, text ? "org on" : "org org-empty");
      cell.dataset.label = label;
      return cell;
    };
    const orgFlag = (label, on) => {
      const b = document.createElement("span");
      b.className = `badge ${on ? "yes" : "no"}`;
      b.textContent = on ? "Ja" : "Nein";
      const cell = td(b, "org flag");
      cell.dataset.label = label;
      return cell;
    };

    tr.append(
      td(badge), td(e.name), td(e.email, "email"),
      orgFlag("Parkschein", e.parking), orgText("Platzierung", e.placement),
      orgText("Sonstiges 1", e.misc1), orgText("Sonstiges 2", e.misc2), orgFlag("Sonstiges 3", e.misc3),
      time, actions
    );
    return tr;
  }

  /* --- Filter & Suche --- */
  $$("[data-filter]").forEach((b) =>
    b.addEventListener("click", () => {
      state.filter = b.dataset.filter;
      $$("[data-filter]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      render();
    })
  );
  $("#search").addEventListener("input", (ev) => {
    state.search = ev.target.value.trim();
    render();
  });

  /* --- Anlegen / Bearbeiten --- */
  function openEntry(entry) {
    state.editingId = entry ? entry.id : null;
    $("#entry-title").textContent = entry ? "Eintrag bearbeiten" : "Eintrag hinzufügen";
    entryForm.reset();
    showErrors(entryForm, {});
    $("#entry-message").textContent = "";
    if (entry) {
      entryForm.elements.attending.value = entry.attending ? "yes" : "no";
      entryForm.elements.name.value = entry.name;
      entryForm.elements.email.value = entry.email;
      entryForm.elements.parking.value = entry.parking ? "yes" : "no";
      entryForm.elements.placement.value = entry.placement || "";
      entryForm.elements.misc1.value = entry.misc1 || "";
      entryForm.elements.misc2.value = entry.misc2 || "";
      entryForm.elements.misc3.value = entry.misc3 ? "yes" : "no";
    }
    entryDialog.showModal();
  }
  $("#entry-new").addEventListener("click", () => openEntry(null));

  entryForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const value = readEntry(entryForm);
    const errors = validateEntry(value);
    showErrors(entryForm, errors);
    if (Object.keys(errors).length) return focusFirstError(entryForm, errors);

    const btn = $("button[type=submit]", entryForm);
    btn.disabled = true;
    try {
      const id = state.editingId;
      const el = entryForm.elements;
      const res = await api(id ? `/api/admin/rsvps/${id}` : "/api/admin/rsvps", {
        method: id ? "PUT" : "POST",
        body: {
          ...value,
          parking: el.parking.value === "yes",
          placement: el.placement.value.trim(),
          misc1: el.misc1.value.trim(),
          misc2: el.misc2.value.trim(),
          misc3: el.misc3.value === "yes",
        },
      });
      if (handleUnauthorized(res)) return entryDialog.close();
      if (res.ok) {
        entryDialog.close();
        await load();
      } else if (res.data.errors) {
        showErrors(entryForm, res.data.errors);
      } else {
        $("#entry-message").textContent = res.data.error || "Speichern fehlgeschlagen.";
      }
    } catch {
      $("#entry-message").textContent = "Keine Verbindung zum Server.";
    } finally {
      btn.disabled = false;
    }
  });

  /* --- Löschen --- */
  function confirmDelete(entry) {
    $("#confirm-text").textContent = `${entry.name} (${entry.email}) wird dauerhaft entfernt.`;
    confirmDialog.returnValue = "";
    confirmDialog.showModal();
    confirmDialog.addEventListener(
      "close",
      async () => {
        if (confirmDialog.returnValue !== "confirm") return;
        const res = await api(`/api/admin/rsvps/${entry.id}`, { method: "DELETE" });
        if (handleUnauthorized(res)) return;
        await load();
      },
      { once: true }
    );
  }

  /* --- Livestream-URL --- */
  const streamForm = $("#stream-form");
  const streamInput = $("#stream-url");
  const streamStatus = $("#stream-status");
  const TYPE_LABEL = { youtube: "YouTube", hls: "HLS-Stream", video: "Videodatei", embed: "Eingebetteter Player" };

  function showStream(data, note) {
    streamInput.value = data.source || "";
    streamStatus.className = "stream-status" + (data.type ? " ok" : "");
    streamStatus.textContent = data.type
      ? `${note ? note + " " : ""}Aktiv: ${TYPE_LABEL[data.type] || data.type}. Zuschauer sehen den Stream ohne Neuladen innerhalb von 10 Sekunden.`
      : `${note ? note + " " : ""}Kein Stream eingetragen. Zuschauer sehen „Die Liveübertragung beginnt in Kürze“.`;
  }

  async function loadStream() {
    const res = await api("/api/admin/stream");
    if (res.ok) showStream(res.data);
  }

  async function saveStream(url) {
    const buttons = $$("button", streamForm);
    buttons.forEach((b) => (b.disabled = true));
    try {
      const res = await api("/api/admin/stream", { method: "PUT", body: { url } });
      if (handleUnauthorized(res)) return;
      if (res.ok) showStream(res.data, "Gespeichert.");
      else {
        streamStatus.className = "stream-status error";
        streamStatus.textContent = res.data.error || "Speichern fehlgeschlagen.";
      }
    } catch {
      streamStatus.className = "stream-status error";
      streamStatus.textContent = "Keine Verbindung zum Server.";
    } finally {
      buttons.forEach((b) => (b.disabled = false));
    }
  }

  streamForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const url = streamInput.value.trim();
    if (!url) {
      streamStatus.className = "stream-status error";
      streamStatus.textContent = "Bitte einen Link eingeben – oder „Entfernen“ wählen.";
      return;
    }
    saveStream(url);
  });

  $("#stream-clear").addEventListener("click", () => {
    if (!streamInput.value && !streamStatus.classList.contains("ok")) return;
    saveStream("");
  });

  /* Bereits angemeldet? (z. B. nach Neuladen) */
  api("/api/admin/session").then((s) => {
    if (s.data.authenticated) enterAdmin();
    else showLogin();
  });
})();
