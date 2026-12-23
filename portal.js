(() => {
  const endpoint = "https://vkrwxvnfstvriibjwuvw.supabase.co/functions/v1/veos-crm/";
  const endereco = new URL("./", location.href);
  const externo = window.fetch.bind(window);
  let token, worker, sequencia = 0;
  const pendentes = new Map();

  function tarefa(dados) {
    const id = ++sequencia;
    return new Promise((resolve,reject) => {
      pendentes.set(id,{resolve,reject});
      worker.postMessage({...dados,id});
    });
  }
  async function sair() {
    try { await externo(endpoint+"sair",{method:"POST",headers:{...VEOS_GATEWAY,"X-Veos-Crm-Session":token}}); }
    finally { worker?.terminate(); token=null; location.reload(); }
  }
  async function iniciar(app) {
    worker = new Worker(new URL("worker.js",endereco));
    worker.onerror = () => {
      for (const p of pendentes.values()) p.reject(new Error("Falha ao iniciar o ambiente do CRM."));
      pendentes.clear();
    };
    worker.onmessage = ({data}) => {
      const p=pendentes.get(data.id);
      if (!p) return;
      pendentes.delete(data.id);
      if (data.status === 401) { worker.terminate(); location.reload(); }
      if (data.erro) p.reject(Object.assign(new Error(data.erro),{status:data.status}));
      else p.resolve(data.resposta);
    };
    await tarefa({iniciar:true,token,programa:app});
    window.fetch = async (alvo,opts={}) => {
      const url = String(alvo);
      if (["/api/email-estimativa","/api/regras-negocio"].includes(url.split("?")[0])) {
        return externo(endpoint+url.slice(5),{method:opts.method||"GET",headers:{...VEOS_GATEWAY,"X-Veos-Crm-Session":token,"Content-Type":"application/json"},body:opts.body});
      }
      if (url === "/api/acesso/sair") { await sair(); return Response.json({}); }
      if (!url.startsWith("/api/") && url!=="/esquema-crm.json") return externo(alvo,opts);
      try {
        const r=await tarefa({metodo:opts.method||"GET",url,corpo:opts.body});
        return new Response(r.dados,{status:r.status,headers:{"Content-Type":r.tipo}});
      } catch(e) { return Response.json({erro:e.message},{status:e.status || 503}); }
    };
    const dom=new DOMParser().parseFromString(app["index.html"],"text/html");
    dom.querySelector(".badge")?.remove();
    dom.querySelector(".side-note")?.remove();
    const scripts=[...dom.querySelectorAll("script[src]")].map(s=>s.getAttribute("src").slice(1));
    dom.querySelectorAll("script").forEach(s=>s.remove());
    for(const nome of ["style.css","zoho-visual.css"]) {
      const style=document.createElement("style"); style.textContent=app[nome];document.head.append(style);
    }
    document.body.replaceChildren(...dom.body.childNodes);
    document.addEventListener("click", async evt => {
      const link=evt.target.closest("a[href^='/api/']");
      if (!link) return;
      evt.preventDefault();
      if (link.dataset.ocupado) return;
      link.dataset.ocupado="1";
      try {
        const r=await fetch(link.getAttribute("href"));
        if(!r.ok) throw new Error((await r.json()).erro);
        const url=URL.createObjectURL(await r.blob());
        const a=document.createElement("a");a.href=url;a.download=link.download||"arquivo";a.click();
        setTimeout(()=>URL.revokeObjectURL(url),30000);
      } catch(e){alert(e.message);}
      finally {delete link.dataset.ocupado;}
    });
    for(const nome of scripts) {
      const script=document.createElement("script");
      script.textContent=app[nome].replaceAll("location.replace('/')","location.reload()");
      document.body.append(script);
    }
  }
  const form=document.querySelector("#entrar");
  form.onsubmit=async evt=>{
    evt.preventDefault();
    const msg=document.querySelector("#mensagem");
    form.querySelector("button").disabled=true;
    try {
      msg.textContent="Verificando acesso…";
      const r=await externo(endpoint+"entrar",{method:"POST",headers:{...VEOS_GATEWAY,"Content-Type":"application/json"},body:JSON.stringify(Object.fromEntries(new FormData(form)))});
      if(!r.ok) throw new Error((await r.json()).erro);
      token=(await r.json()).token; form.elements.senha.value="";
      msg.textContent="Abrindo seus módulos e registros…";
      const p=await externo(endpoint+"programa",{headers:{...VEOS_GATEWAY,"X-Veos-Crm-Session":token}});
      if(!p.ok) throw new Error("Não foi possível carregar o aplicativo.");
      await iniciar(await p.json());
    } catch(e){
      worker?.terminate(); msg.textContent=e.message;form.querySelector("button").disabled=false;
    }
  };
})();
