importScripts("./runtime/pyodide.js");
importScripts("./projeto.js");
const endpoint = "https://vkrwxvnfstvriibjwuvw.supabase.co/functions/v1/veos-crm/";
let sessao, py, motor, base, revisao, recarregar = false, fila = Promise.resolve();

async function nuvem(rota, corpo) {
  const opts = {headers: {...VEOS_GATEWAY,"X-Veos-Crm-Session":sessao}, cache: "no-store"};
  if (corpo !== undefined) {
    opts.method = "POST";
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(corpo);
  }
  const r = await fetch(endpoint + rota, opts);
  if (!r.ok) {
    const e = (await r.json().catch(() => ({}))).erro || "Falha de conexão com o VEOS.";
    throw Object.assign(new Error(e), {status: r.status});
  }
  return r;
}

function lista(proxy) {
  try { return proxy.toJs(); } finally { proxy.destroy(); }
}

async function sincronizar() {
  if (recarregar) {
    py.FS.writeFile("/tmp/veos.db", base);
    motor.abrir_base();
    revisao = 0;
    recarregar = false;
  }
  for (;;) {
    const lote = await (await nuvem("delta?apos=" + revisao)).json();
    if (!lote.length) return;
    const item = lote[0];
    if (Number(item.revisao) !== revisao + 1) throw new Error("Sequência de alterações indisponível.");
    motor.atualizar(JSON.stringify(item.dados));
    revisao++;
  }
}

async function iniciar(m) {
  sessao = m.token;
  const runtime = new URL("./runtime/", self.location.href).href;
  py = await loadPyodide({indexURL: runtime});
  await py.loadPackage(["sqlite3", "hashlib", "ssl"]);
  for (const [nome, texto] of Object.entries(m.programa)) {
    if (nome.endsWith(".py")) py.FS.writeFile("/home/pyodide/" + nome, texto);
  }
  // A API do projeto valida a sessão antes de entregar a base e em toda gravação.
  py.FS.writeFile("/home/pyodide/acesso.py", "from contextvars import ContextVar\nAUTOR=ContextVar('autor',default=None)\ndef configurado(db): return True\n");
  py.runPython("import os,sys; os.environ['VOS_DB']='/tmp/veos.db'; sys.path.insert(0,'/home/pyodide')");
  motor = py.pyimport("navegador");
  const compactada = await nuvem("base");
  base = new Uint8Array(await new Response(compactada.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  recarregar = true;
  await sincronizar();
}

async function backup() {
  const ids = lista(motor.preparar_backup());
  try {
    for (const id of ids) {
      const r = await nuvem("anexo?id=" + id);
      py.FS.writeFile("/tmp/anexo.bin", new Uint8Array(await r.arrayBuffer()));
      motor.preencher_anexo(id, "/tmp/anexo.bin");
      py.FS.unlink("/tmp/anexo.bin");
    }
    return {status:200, tipo:"application/vnd.sqlite3", dados:py.FS.readFile("/tmp/exportacao.db")};
  } finally {
    py.FS.unlink("/tmp/exportacao.db");
  }
}

async function atender(m) {
  if (m.iniciar) { await iniciar(m); return {ok:true}; }
  await sincronizar();
  if (m.url === "/api/backup") return await backup();
  if (m.url.startsWith("/api/anexo?")) {
    const id = new URL(m.url, self.location.origin).searchParams.get("id");
    const r = await nuvem("anexo?id=" + encodeURIComponent(id));
    return {status:200,tipo:"application/octet-stream",dados:new Uint8Array(await r.arrayBuffer())};
  }
  const escrita = m.metodo === "POST";
  let resposta;
  try {
    resposta = lista(motor.consultar(m.metodo, m.url, m.corpo || ""));
    if (escrita) {
      if (resposta[0] >= 400) { recarregar = true; }
      else {
        const mudancas = JSON.parse(motor.alteracoes());
        if (mudancas.length) {
          const operacao = {revisao, operacao:crypto.randomUUID(), mudancas};
          let r;
          try { r = await nuvem("aplicar", operacao); }
          catch(e) {
            if (e.status && e.status < 500) throw e;
            r = await nuvem("aplicar", operacao);
          }
          revisao = Number((await r.json()).revisao);
          motor.confirmar();
        }
      }
    }
  } catch (e) {
    if (escrita) recarregar = true;
    throw e;
  }
  return {status:resposta[0],tipo:resposta[1],dados:resposta[2]};
}

self.onmessage = ({data}) => {
  fila = fila.then(async () => {
    try {
      const resposta = await atender(data);
      const transfer = resposta.dados instanceof Uint8Array ? [resposta.dados.buffer] : [];
      self.postMessage({id:data.id, resposta}, transfer);
    } catch (e) {
      self.postMessage({id:data.id,erro:e.message,status:e.status || 503});
    }
  });
};
