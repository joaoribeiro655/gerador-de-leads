"use strict";

/**
 * Fonte CNPJ / Receita Federal (grátis):
 *  - listByCnae(): lista empresas por CNAE + município usando a API pública da
 *    Casa dos Dados (best-effort; pode ter limite de uso).
 *  - enrichByCnpj(): enriquece um CNPJ específico via BrasilAPI (estável).
 *
 * CNAEs úteis para concessionárias:
 *  4511-1/01  Comércio a varejo de automóveis, camionetas e utilitários novos
 *  4511-1/02  Comércio a varejo de automóveis, camionetas e utilitários usados
 */

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

const CASA_DOS_DADOS = "https://api.casadosdados.com.br/v2/public/cnpj/search";
const BRASILAPI = "https://brasilapi.com.br/api/cnpj/v1/";

// As 27 unidades federativas — usadas no modo "Brasil inteiro" para varrer o
// país todo pela base da Receita (que cobre 100% das empresas ativas).
const UFS = [
  "AC", "AL", "AP", "AM", "BA", "CE", "DF", "ES", "GO",
  "MA", "MT", "MS", "MG", "PA", "PB", "PR", "PE", "PI",
  "RJ", "RN", "RS", "RO", "RR", "SC", "SP", "SE", "TO",
];

function onlyDigits(s) {
  return (s || "").replace(/\D/g, "");
}

/**
 * Um sócio do QSA é pessoa jurídica (outra empresa) — não serve como decisor
 * para contato. Detecta pelo documento (CNPJ tem 14 dígitos; CPF vem mascarado
 * com poucos dígitos) ou pelo identificador da Receita (1 = PJ).
 */
function isSocioPj(s) {
  const doc = onlyDigits(s.cnpj_cpf_do_socio || s.cpf_cnpj_socio || "");
  if (doc.length >= 12) return true;
  const ident = s.identificador_de_socio ?? s.identificador_socio ?? null;
  return ident === 1 || ident === "1";
}

/** Peso do cargo: quanto maior, mais "dono/decisor" é. */
function roleRank(role) {
  const r = (role || "").toLowerCase();
  if (/presidente/.test(r)) return 6;
  if (/administrador/.test(r)) return 5; // sócio-administrador, administrador
  if (/diretor/.test(r)) return 4;
  if (/titular/.test(r)) return 3; // empresário/titular (EI/MEI)
  if (/s[óo]cio/.test(r)) return 2;
  return 1;
}

/**
 * Escolhe o sócio que provavelmente é o decisor a partir do QSA da Receita.
 * Ignora sócios pessoa jurídica e ranqueia por cargo
 * (presidente > administrador > diretor > titular > sócio).
 */
function pickDecisorFromQsa(qsa) {
  const all = (Array.isArray(qsa) ? qsa : [])
    .map((s) => ({
      name: (s.nome_socio || s.nome || "").trim(),
      role: (s.qualificacao_socio || s.qual || "").trim(),
      pj: isSocioPj(s),
    }))
    .filter((p) => p.name);

  const partners = all.filter((p) => !p.pj);
  const pool = partners.length ? partners : all; // se só houver PJ, usa mesmo assim
  if (!pool.length) return { name: "", role: "", partners: all };

  const chefe = pool
    .map((p, i) => ({ ...p, i }))
    .sort((a, b) => roleRank(b.role) - roleRank(a.role) || a.i - b.i)[0];

  return { name: chefe.name, role: chefe.role, partners: pool };
}

function mapCasaItem(item, city) {
  const phone = item.ddd_telefone_1 || item.telefone || "";
  return {
    company: item.nome_fantasia || item.razao_social || "",
    name: "",
    category: item.cnae_fiscal_descricao || "",
    phone,
    whatsapp: "",
    email: item.email || "",
    website: "",
    instagram: "",
    address: [item.logradouro, item.numero, item.bairro, item.municipio, item.uf]
      .filter(Boolean)
      .join(", "),
    city: item.municipio || city || "",
    rating: "",
    reviews: "",
    cnpj: onlyDigits(item.cnpj),
    source: "cnpj",
    mapsUrl: "",
    instagramHandle: "",
  };
}

/**
 * Lista empresas por CNAE + (uf/município). Best-effort contra a Casa dos Dados.
 * @param {{cnaes?:string[], uf?:string, city?:string, limit?:number}} opts
 */
async function listByCnae(opts = {}) {
  const { cnaes = ["4511101", "4511102"], uf, city, limit = 50, onProgress } = opts;
  const body = {
    query: {
      termo: [],
      atividade_principal: cnaes,
      natureza_juridica: [],
      uf: uf ? [uf.toUpperCase()] : [],
      municipio: city ? [city] : [],
      situacao_cadastral: "ATIVA",
    },
    range_query: {},
    extras: { somente_mei: false, excluir_mei: false, com_email: true, incluir_atividade_secundaria: false },
    page: 1,
  };

  const leads = [];
  for (let page = 1; leads.length < limit; page++) {
    body.page = page;
    let json;
    try {
      const res = await fetch(CASA_DOS_DADOS, {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": UA },
        body: JSON.stringify(body),
      });
      const ct = res.headers.get("content-type") || "";
      // A Casa dos Dados passou a proteger o acesso com Cloudflare: em vez de
      // JSON, devolve uma página de desafio ("Just a moment…"). Detectamos isso
      // e avisamos, em vez de silenciosamente retornar zero.
      if (!res.ok || !ct.includes("json")) {
        const sample = await res.text().catch(() => "");
        if (/just a moment|cloudflare|challenge|captcha/i.test(sample) || !ct.includes("json")) {
          onProgress &&
            onProgress("⚠️ Base CNPJ (Casa dos Dados) está bloqueada por Cloudflare — use o Google Maps.");
        }
        break;
      }
      json = await res.json();
    } catch {
      break;
    }
    const items = json?.data?.cnpj || json?.cnpj || [];
    if (!items.length) break;
    for (const it of items) {
      leads.push(mapCasaItem(it, city));
      if (leads.length >= limit) break;
    }
    const totalPages = json?.data?.count ? Math.ceil(json.data.count / 20) : page;
    if (page >= totalPages) break;
  }
  return leads;
}

/** Enriquece um CNPJ via BrasilAPI. Retorna campos úteis ou null. */
async function enrichByCnpj(cnpj) {
  const digits = onlyDigits(cnpj);
  if (digits.length !== 14) return null;
  try {
    const res = await fetch(BRASILAPI + digits, { headers: { "User-Agent": UA } });
    if (!res.ok) return null;
    const d = await res.json();
    const ddd = d.ddd_telefone_1 || "";
    const decisor = pickDecisorFromQsa(d.qsa);
    return {
      company: d.nome_fantasia || d.razao_social || "",
      category: d.cnae_fiscal_descricao || "",
      phone: ddd,
      email: d.email || "",
      address: [d.logradouro, d.numero, d.bairro, d.municipio, d.uf].filter(Boolean).join(", "),
      city: d.municipio || "",
      cnpj: digits,
      decisor: decisor.name, // nome do sócio/administrador (Receita)
      decisorRole: decisor.role,
      partners: decisor.partners,
    };
  } catch {
    return null;
  }
}

module.exports = { listByCnae, enrichByCnpj, onlyDigits, pickDecisorFromQsa, UFS };
