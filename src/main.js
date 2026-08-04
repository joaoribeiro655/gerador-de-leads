"use strict";

const { app, BrowserWindow, ipcMain, dialog, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const { scrapeGoogleMaps } = require("./sources/googleMaps");
const { extractFromWebsite, phoneToWhatsapp } = require("./sources/website");
const { listByCnae, enrichByCnpj, UFS } = require("./sources/cnpj");
const { enrichLinkedin } = require("./sources/linkedin");
const { createSearcher } = require("./sources/websearch");
const { bestGuessEmail, bestVerifiedEmail, domainFromUrl, pickBestEmail } = require("./sources/email");
const { findEmailBySearch } = require("./sources/emailSearch");
const { validateEmail, STATUS_LABEL } = require("./sources/emailValidate");
const wa = require("./sources/whatsapp");
const { buildCsv } = require("./csv");
const { checkForUpdates } = require("./updater");

let waStop = false;

let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 900,
    minHeight: 640,
    backgroundColor: "#070b14",
    title: "Gerador de Leads",
    icon: path.join(__dirname, "..", "build", "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.removeMenu?.();
  mainWindow.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
}

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });

  // Auto-update ao abrir: só no app empacotado (em dev não faz sentido).
  // Silencioso — só avisa se realmente houver versão nova.
  if (app.isPackaged) {
    setTimeout(() => {
      checkForUpdates({ silent: true, parentWindow: mainWindow });
    }, 3000);
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

/** Deduplica por site (domínio), depois por empresa+telefone. */
function dedupe(leads) {
  const seen = new Set();
  const out = [];
  for (const l of leads) {
    let key = "";
    if (l.website) {
      try {
        key = "site:" + new URL(/^https?:/.test(l.website) ? l.website : "https://" + l.website).hostname;
      } catch {
        key = "";
      }
    }
    if (!key) key = "co:" + (l.company || "").toLowerCase().trim() + "|" + (l.phone || "").replace(/\D/g, "");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(l);
  }
  return out;
}

ipcMain.handle("run", async (event, params) => {
  const progress = (msg) => event.sender.send("progress", msg);
  const {
    cities = [],
    businessType = "concessionária",
    limit = 30,
    sources = {},
    cnae = ["4511101", "4511102"],
    uf = "",
    titles = [],
    onlyWithEmail = false,
    deepEmail = false,
    preferDecisor = false,
    nationwide = false,
  } = params || {};

  let leads = [];

  try {
    // 1) Google Maps (fonte principal)
    if (sources.maps) {
      const antes = leads.length;
      const targets = cities.length ? cities : [""];
      for (const city of targets) {
        const query = city ? `${businessType} em ${city}` : businessType;
        const found = await scrapeGoogleMaps({ query, limit, onProgress: progress });
        for (const f of found) f.city = f.city || city;
        leads.push(...found);
      }
      progress(`Google Maps: ${leads.length - antes} empresas.`);
    }

    // 2) Base de CNPJ (Casa dos Dados) — lista por CNAE + município/UF.
    //    No modo "Brasil inteiro", varre as 27 UFs (cobertura nacional real,
    //    sem depender de digitar cidade por cidade).
    if (sources.cnpj) {
      const antes = leads.length;
      if (nationwide) {
        progress("Base CNPJ — varrendo o Brasil inteiro (27 UFs)…");
        let i = 0;
        for (const estado of UFS) {
          progress(`CNPJs por CNAE em ${estado} (${++i}/${UFS.length})…`);
          const found = await listByCnae({ cnaes: cnae, uf: estado, city: "", limit, onProgress: progress });
          leads.push(...found);
        }
      } else {
        const targets = cities.length ? cities : [""];
        for (const city of targets) {
          progress(`Buscando CNPJs (${city || uf || "geral"})…`);
          const found = await listByCnae({ cnaes: cnae, uf, city, limit, onProgress: progress });
          leads.push(...found);
        }
      }
      progress(`Base CNPJ: ${leads.length - antes} empresas.`);
    }

    leads = dedupe(leads);
    progress(`${leads.length} empresas após deduplicar.`);

    // 3) Coleta de e-mails/WhatsApp pelo site. Guardamos TODOS os e-mails
    //    (lead.emailsFound) para escolher o melhor depois, com o nome do
    //    decisor em mãos — em vez de fixar o primeiro (que costuma ser lixo).
    if (sources.site) {
      const comSite = leads.filter((l) => l.website);
      let done = 0;
      for (const lead of comSite) {
        const info = await extractFromWebsite(lead.website);
        lead.emailsFound = info.emails || [];
        if (info.whatsapp) lead.whatsapp = info.whatsapp;
        if (info.instagram) lead.instagram = info.instagram;
        progress(`E-mails: ${++done}/${comSite.length}…`);
      }
    }

    // 4) Enriquecimento por CNPJ (BrasilAPI) — soma o e-mail aos candidatos.
    if (sources.cnpj) {
      const comCnpj = leads.filter((l) => l.cnpj);
      let done = 0;
      for (const lead of comCnpj) {
        const info = await enrichByCnpj(lead.cnpj);
        if (info) {
          if (info.email) {
            lead.emailsFound = lead.emailsFound || [];
            if (!lead.emailsFound.includes(info.email)) lead.emailsFound.push(info.email);
          }
          lead.phone = lead.phone || info.phone;
          lead.address = lead.address || info.address;
          // Nome do dono/sócio pela Receita → alvo do e-mail de decisor.
          if (info.decisor && !lead.name) {
            lead.name = info.decisor;
            lead.decisorTitle = lead.decisorTitle || info.decisorRole || "Sócio/Administrador";
            lead.decisorSource = "Receita (QSA)";
          }
        }
        progress(`CNPJ: ${++done}/${comCnpj.length}…`);
      }
    }

    // 5) LinkedIn — coleta híbrida (acha o perfil do decisor via busca web, sem login)
    if (sources.linkedin) {
      const searcher = await createSearcher();
      try {
        await enrichLinkedin(leads, {
          titles: titles.length ? titles : undefined,
          searchHtml: searcher.search,
          onProgress: progress,
        });
      } finally {
        searcher.close();
      }
    }

    // 6) E-mail provável do decisor (nome do decisor + domínio da empresa).
    //    Calculado sempre que há decisor + site, para servir de alvo/reserva.
    if (sources.site) {
      const alvo = leads.filter((l) => l.name && l.website && !l.emailGuess);
      let done = 0;
      for (const lead of alvo) {
        // Com "verificação profunda", testa os padrões no servidor e trava no
        // que a caixa aceita — bem mais assertivo que só chutar o mais comum.
        const guess = deepEmail
          ? await bestVerifiedEmail(lead.name, domainFromUrl(lead.website))
          : await bestGuessEmail(lead.name, domainFromUrl(lead.website));
        if (guess) lead.emailGuess = guess;
        progress(`E-mail do decisor${deepEmail ? " (verificando)" : ""}: ${++done}/${alvo.length}…`);
      }
    }

    // 6.5) Escolhe o MELHOR e-mail de cada lead, priorizando o do decisor.
    //      Com "preferDecisor" (modo estrito), descarta caixas genéricas.
    for (const lead of leads) {
      const picked = pickBestEmail(lead.emailsFound || [], lead.name, {
        strictDecisor: preferDecisor,
      });
      if (picked.email) {
        lead.email = picked.email;
        lead.emailKind = picked.kind;
      } else if (preferDecisor && lead.emailGuess) {
        // Sem e-mail de decisor no site, mas temos um provável: promove.
        lead.email = lead.emailGuess;
        lead.emailKind = "decisor-provavel";
        lead.emailGuess = "";
      }
    }

    // 7) WhatsApp a partir do telefone coletado (sempre, é grátis e instantâneo)
    for (const lead of leads) {
      if (!lead.whatsapp && lead.phone) {
        const wa = phoneToWhatsapp(lead.phone);
        if (wa) lead.whatsapp = wa;
      }
    }

    // 7.5) Fonte extra: busca web de e-mail para quem ficou sem.
    if (sources.websearchEmail) {
      const semEmail = leads.filter((l) => l.company && !l.email);
      if (semEmail.length) {
        const searcher = await createSearcher();
        try {
          let done = 0;
          for (const lead of semEmail) {
            const hit = await findEmailBySearch(lead, searcher.search);
            if (hit?.email) {
              lead.email = hit.email;
              lead.emailSource = "busca web";
              if (hit.website && !lead.website) lead.website = hit.website;
            }
            progress(`Busca extra de e-mail: ${++done}/${semEmail.length}…`);
          }
        } finally {
          searcher.close();
        }
      }
    }

    // 7.6) Validação dos e-mails (MX sempre; SMTP se "verificação profunda").
    const comEmail = leads.filter((l) => l.email);
    if (comEmail.length) {
      let done = 0;
      for (const lead of comEmail) {
        const v = await validateEmail(lead.email, { smtp: deepEmail });
        lead.emailStatus = v.status;
        lead.emailStatusLabel = STATUS_LABEL[v.status] || v.status;
        progress(`Validando e-mails${deepEmail ? " (SMTP)" : ""}: ${++done}/${comEmail.length}…`);
      }
    }

    // 8) Filtro opcional: manter só quem tem e-mail confirmado.
    if (onlyWithEmail) {
      const antes = leads.length;
      leads = leads.filter((l) => l.email);
      progress(`Filtro "só com e-mail": ${leads.length} de ${antes}.`);
    }

    progress(`Concluído: ${leads.length} leads.`);
    return { ok: true, leads };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});

ipcMain.handle("export-csv", async (_event, leads) => {
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
    title: "Salvar lista de leads",
    defaultPath: `leads-${new Date().toISOString().slice(0, 10)}.csv`,
    filters: [{ name: "CSV", extensions: ["csv"] }],
  });
  if (canceled || !filePath) return { ok: false };
  fs.writeFileSync(filePath, buildCsv(leads), "utf8");
  return { ok: true, filePath };
});

ipcMain.handle("open-external", async (_event, url) => {
  if (url) await shell.openExternal(url);
  return { ok: true };
});

// Verificação manual de atualização (botão na tela). Mostra retorno mesmo
// quando já está atualizado ou quando a checagem falha.
ipcMain.handle("check-updates", async () => {
  return checkForUpdates({ silent: false, parentWindow: mainWindow });
});

// ---- WhatsApp (API não oficial via Baileys) ----
ipcMain.handle("wa-connect", async (event) => {
  try {
    const authDir = path.join(app.getPath("userData"), "wa-auth");
    const status = await wa.connect({
      authDir,
      onUpdate: (u) => event.sender.send("wa-update", u),
    });
    return { ok: true, status };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});

ipcMain.handle("wa-status", async () => ({ ok: true, status: wa.getStatus() }));

ipcMain.handle("wa-send", async (event, payload) => {
  waStop = false;
  try {
    const summary = await wa.sendBulk({
      ...payload,
      onProgress: (p) => event.sender.send("wa-progress", p),
      isStopped: () => waStop,
    });
    return { ok: true, ...summary };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});

ipcMain.handle("wa-stop", async () => {
  waStop = true;
  return { ok: true };
});

ipcMain.handle("wa-logout", async () => {
  await wa.logout();
  return { ok: true };
});
