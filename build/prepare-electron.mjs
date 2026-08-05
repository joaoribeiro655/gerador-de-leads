// Prepara o Electron para abrir SEM o bloqueio do macOS ("contém malware").
//
// Roda automaticamente antes de todo `npm start` (hook "prestart"), então
// não importa como o app é aberto (abrir.command OU npm start): a quarentena
// é removida e o Electron é reassinado localmente (ad-hoc) toda vez.
//
// Em Apple Silicon o app precisa de assinatura para rodar; quando o Gatekeeper
// quebra a assinatura original do binário baixado pelo npm, isto conserta.
// Fora do macOS o script não faz nada.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)));
const appPath = path.join(root, "node_modules", "electron", "dist", "Electron.app");

function run(cmd, args) {
  try {
    execFileSync(cmd, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

if (process.platform !== "darwin") {
  // Só faz sentido no macOS — em qualquer outro SO sai calado.
  process.exit(0);
}

if (!existsSync(appPath)) {
  // Electron ainda não instalado (ou instalação incompleta). O abrir.command
  // cuida de reinstalar; aqui apenas não travamos o start.
  console.log("ℹ️  Electron não encontrado ainda — pulando o preparo.");
  process.exit(0);
}

// 1) Remove a "quarentena" (com.apple.quarantine) e demais atributos estendidos
//    que fazem o Gatekeeper bloquear como se fosse malware.
run("xattr", ["-cr", path.join(root, "node_modules", "electron")]);

// 2) Reassina localmente (ad-hoc). Sem isso, o Apple Silicon recusa o binário.
const signed = run("codesign", ["--force", "--deep", "--sign", "-", appPath]);
console.log(signed ? "✅ Electron preparado (assinado localmente)." : "⚠️  Não deu para reassinar o Electron (seguindo mesmo assim).");
