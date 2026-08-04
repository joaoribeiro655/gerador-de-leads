"use strict";

/**
 * Google Maps — raspagem usando o próprio Chromium do Electron (sem chave, grátis).
 *
 * Estratégia:
 *  1. Abre uma janela invisível e carrega a busca (ex.: "concessionária em Curitiba").
 *  2. Rola o painel de resultados para carregar mais lugares e coleta os links.
 *  3. Abre cada lugar e extrai nome, telefone, site, endereço, categoria e nota.
 *
 * ⚠️ O HTML do Google Maps muda de tempos em tempos. Os seletores abaixo estão
 * isolados em CONSTS para facilitar manutenção quando algo parar de funcionar.
 */

const { BrowserWindow, session } = require("electron");

// User-Agent de um Chrome real — o Google serve páginas diferentes (e barra mais)
// quando acha que é um navegador "estranho".
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const SEL = {
  feed: 'div[role="feed"]',
  placeLink: "a.hfpxzc, a[href*='/maps/place/']",
  name: "h1.DUwDvf, h1",
  phone: 'button[data-item-id^="phone:tel:"]',
  website: 'a[data-item-id="authority"]',
  address: 'button[data-item-id="address"]',
  category: 'button[jsaction*="category"]',
  rating: "div.F7nice span[aria-hidden='true']",
  reviews: "div.F7nice span[aria-label*='avalia'], div.F7nice span[aria-label*='review']",
};

// Presença dos resultados = o feed OU ao menos um link de lugar já renderizado.
const RESULTS_READY = `!!document.querySelector('div[role="feed"]') || !!document.querySelector("a[href*='/maps/place/']")`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function searchUrl(query) {
  return "https://www.google.com/maps/search/" + encodeURIComponent(query) + "?hl=pt-BR";
}

/**
 * Injeta cookies de consentimento para pular a tela "Antes de continuar…"
 * do Google (que, num perfil novo, impede o Maps de mostrar resultados).
 */
async function primeConsent() {
  const jar = session.defaultSession.cookies;
  const common = { domain: ".google.com", path: "/", secure: true };
  const tries = [
    { url: "https://www.google.com", name: "SOCS", value: "CAISNQgDEitib3FfaWRlbnRpdHlmcm9udGVuZAAaAnB0IAEaBgiA_LyaBg", ...common },
    { url: "https://www.google.com", name: "CONSENT", value: "YES+cb.20240101-00-p0.pt+FX+000", ...common },
  ];
  for (const c of tries) {
    try {
      await jar.set(c);
    } catch {
      /* ignora cookie que não colar */
    }
  }
}

/** Tenta achar e clicar um botão de "Aceitar/Concordar" da tela de consentimento. */
async function dismissConsent(wc) {
  const clicked = await wc
    .executeJavaScript(
      `(() => {
        const rx = /^(aceitar tudo|aceito|concordo|aceitar|accept all|i agree|agree)$/i;
        const btns = [...document.querySelectorAll('button, [role="button"], input[type="submit"]')];
        const hit = btns.find(b => rx.test((b.innerText || b.value || '').trim()));
        if (hit) { hit.click(); return true; }
        return false;
      })()`,
    )
    .catch(() => false);
  return clicked;
}

/** Snapshot do que a página está mostrando — para diagnosticar bloqueios. */
async function pageDiag(wc) {
  return wc
    .executeJavaScript(
      `({ url: location.href, title: document.title,
          body: (document.body ? document.body.innerText.slice(0,160).replace(/\\s+/g,' ').trim() : '') })`,
    )
    .catch(() => ({ url: "", title: "", body: "" }));
}

async function waitForSelector(wc, selector, timeout = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const ok = await wc
      .executeJavaScript(`!!document.querySelector(${JSON.stringify(selector)})`)
      .catch(() => false);
    if (ok) return true;
    await sleep(500);
  }
  return false;
}

async function waitForExpr(wc, expr, timeout = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const ok = await wc.executeJavaScript(expr).catch(() => false);
    if (ok) return true;
    await sleep(500);
  }
  return false;
}

/**
 * Raspa lugares do Google Maps para uma busca.
 * @param {{query:string, limit:number, onProgress?:Function}} opts
 * @returns {Promise<Array>}
 */
async function scrapeGoogleMaps({ query, limit = 30, onProgress }) {
  const log = (msg) => onProgress && onProgress(msg);

  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: { offscreen: false, javascript: true, images: false },
  });
  win.webContents.setUserAgent(UA);

  try {
    log(`Abrindo Google Maps: "${query}"…`);
    await primeConsent();
    await win.loadURL(searchUrl(query));

    let ok = await waitForExpr(win.webContents, RESULTS_READY, 25000);

    // Perfil novo costuma cair na tela "Antes de continuar…": tenta aceitar e
    // esperar de novo.
    if (!ok) {
      const dismissed = await dismissConsent(win.webContents);
      if (dismissed) {
        log("Passando pela tela de consentimento do Google…");
        await sleep(1500);
        ok = await waitForExpr(win.webContents, RESULTS_READY, 20000);
      }
    }

    if (!ok) {
      const d = await pageDiag(win.webContents);
      const motivo = /consent|antes de continuar|before you continue/i.test(d.title + " " + d.body)
        ? "tela de consentimento do Google"
        : /sorry|unusual traffic|captcha|not a robot|recaptcha/i.test(d.title + " " + d.body)
          ? "captcha/tráfego incomum"
          : "layout desconhecido";
      log(`Maps não carregou (${motivo}). Página: "${d.title || d.url || "?"}"`);
      return [];
    }

    // Rola o painel para carregar mais resultados.
    log("Carregando resultados (rolando a lista)…");
    await win.webContents.executeJavaScript(`(async () => {
      const feed = document.querySelector(${JSON.stringify(SEL.feed)});
      if (!feed) return;
      let lastH = 0;
      for (let i = 0; i < 25; i++) {
        feed.scrollTop = feed.scrollHeight;
        await new Promise(r => setTimeout(r, 1300));
        if (feed.scrollHeight === lastH) break;
        lastH = feed.scrollHeight;
      }
    })()`);

    // Coleta os links únicos dos lugares.
    let links = await win.webContents.executeJavaScript(
      `Array.from(document.querySelectorAll(${JSON.stringify(SEL.placeLink)}))
        .map(a => a.href).filter(h => h && h.includes('/maps/place/'))`,
    );
    links = [...new Set(links)].slice(0, limit);
    log(`${links.length} lugares encontrados. Coletando detalhes…`);

    const leads = [];
    for (let i = 0; i < links.length; i++) {
      try {
        await win.loadURL(links[i]);
        await waitForSelector(win.webContents, SEL.name, 15000);
        await sleep(600);
        const data = await win.webContents.executeJavaScript(`(() => {
          const q = (s) => document.querySelector(s);
          const txt = (el) => (el ? el.textContent.trim() : "");
          const sel = ${JSON.stringify(SEL)};
          const phoneBtn = q(sel.phone);
          const phone = phoneBtn
            ? (phoneBtn.getAttribute("data-item-id") || "").replace("phone:tel:", "")
            : "";
          const siteEl = q(sel.website);
          const addrEl = q(sel.address);
          const addr = addrEl
            ? (addrEl.getAttribute("aria-label") || addrEl.textContent || "").replace(/^Endereço:?\\s*/i, "").trim()
            : "";
          const reviewsEl = q(sel.reviews);
          return {
            name: txt(q(sel.name)),
            phone,
            website: siteEl ? siteEl.href : "",
            address: addr,
            category: txt(q(sel.category)),
            rating: txt(q(sel.rating)),
            reviews: reviewsEl ? (reviewsEl.getAttribute("aria-label") || reviewsEl.textContent || "").replace(/\\D/g, "") : "",
          };
        })()`);

        if (data && data.name) {
          leads.push({
            company: data.name,
            name: "",
            category: data.category || "",
            phone: (data.phone || "").trim(),
            whatsapp: "",
            email: "",
            website: data.website || "",
            instagram: "",
            address: data.address || "",
            city: "",
            rating: data.rating || "",
            reviews: data.reviews || "",
            cnpj: "",
            source: "google_maps",
            mapsUrl: links[i],
            linkedinSearch: "",
          });
        }
        log(`Coletados ${leads.length}/${links.length}…`);
      } catch {
        /* pula lugar que falhar */
      }
    }

    return leads;
  } finally {
    win.destroy();
  }
}

module.exports = { scrapeGoogleMaps };
