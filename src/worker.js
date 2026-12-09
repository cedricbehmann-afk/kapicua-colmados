// API de IA para los colmados (Workers AI) + sitio estático.
// /api/despensa  → el cliente manda fotos de su nevera/alacena; sugerimos SOLO productos del colmado.
// /api/inventario → el colmadero manda fotos (o cuadros de un video) de su mercancía; contamos lo que se ve.
// Las fotos no se guardan: se analizan y se descartan.

const MAIN_MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";
const BACKUP_MODEL = "@cf/meta/llama-3.2-11b-vision-instruct";
const MAX_IMAGES = 4;
const MAX_IMAGE_CHARS = 1_500_000; // ~1.1 MB por foto en base64

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

function cleanImages(list) {
  if (!Array.isArray(list) || !list.length) throw new Error("Manda al menos una foto.");
  return list.slice(0, MAX_IMAGES).map((s) => {
    if (typeof s !== "string" || !/^data:image\/(jpeg|png|webp);base64,/.test(s)) throw new Error("Formato de foto no válido.");
    if (s.length > MAX_IMAGE_CHARS) throw new Error("La foto es demasiado grande.");
    return s;
  });
}

function cleanCatalog(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 400).map((p) => ({
    id: String(p.id || "").slice(0, 40),
    n: String(p.n || "").slice(0, 60),
    u: String(p.u || "").slice(0, 30),
    ok: p.ok !== false,
  })).filter((p) => p.id && p.n);
}

function parseJSON(out) {
  if (out && typeof out === "object" && !Array.isArray(out)) {
    if (out.response && typeof out.response === "object") return out.response;
    if (typeof out.response === "string") out = out.response;
    else if (typeof out.result === "string") out = out.result;
    else return out;
  }
  const s = String(out || "");
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error("La IA no devolvió un resultado claro. Prueba con otra foto.");
  return JSON.parse(s.slice(a, b + 1));
}

async function vision(env, system, text, images) {
  try {
    const content = [{ type: "text", text }, ...images.map((url) => ({ type: "image_url", image_url: { url } }))];
    const out = await env.AI.run(MAIN_MODEL, {
      messages: [{ role: "system", content: system }, { role: "user", content }],
      max_tokens: 1500,
      temperature: 0.2,
    });
    return parseJSON(out);
  } catch (e) {
    if (!images.length) throw e;
    // Plan B: modelo de visión de una sola foto (pide aceptar la licencia la primera vez).
    const run = () => env.AI.run(BACKUP_MODEL, {
      messages: [{ role: "system", content: system }, { role: "user", content: text }],
      image: images[0],
      max_tokens: 1500,
    });
    let out;
    try { out = await run(); }
    catch (e2) {
      if (/agree|licen/i.test(String(e2 && e2.message))) { await env.AI.run(BACKUP_MODEL, { prompt: "agree" }); out = await run(); }
      else throw e;
    }
    return parseJSON(out);
  }
}

async function despensa(env, body) {
  const wish = String(body.texto || "").slice(0, 400).trim();
  const images = Array.isArray(body.images) && body.images.length ? cleanImages(body.images) : [];
  if (!images.length && !wish) throw new Error("Toma una foto o dime qué te falta.");
  const catalog = cleanCatalog(body.catalog).filter((p) => p.ok);
  if (!catalog.length) throw new Error("El colmado no tiene productos disponibles ahora.");
  const healthy = !!body.sano;
  const system = "Eres el ayudante de un colmado dominicano. Hablas español sencillo, cálido y respetuoso. Respondes SOLO con JSON válido, sin texto extra.";
  const text = [
    images.length ? "Estas fotos son de la nevera, la alacena o las gavetas de un cliente." : "El cliente no mandó fotos: guíate solo por lo que dice. Deja frescos vacío.",
    "1) Mira qué come normalmente, sin juzgar.",
    "2) Sugiere lo que le falta o se le está acabando, usando SOLO productos de este catálogo (usa su id). Máximo 8.",
    "3) Nunca menciones supermercados ni otras tiendas. Si algo no está en el catálogo, no lo sugieras.",
    healthy ? "4) El cliente quiere comer un poco más sano: entre las opciones del catálogo, prioriza las más sanas. Sin números, sin calorías, sin dietas." : "4) Respeta sus gustos tal como son.",
    "5) Para los alimentos frescos que se vean (frutas, vegetales, carnes, pescado, lácteos, pan, comida guardada), da los días máximos orientativos para comerlos, siendo prudente.",
    wish ? `El cliente dice: «${wish}». Tenlo en cuenta primero.` : "",
    "Catálogo (id | producto | unidad):",
    ...catalog.map((p) => `${p.id} | ${p.n} | ${p.u}`),
    'Formato exacto: {"resumen":"1 o 2 frases","sugerencias":[{"id":"...","por_que":"frase corta"}],"frescos":[{"producto":"...","dias":2,"consejo":"frase corta"}]}',
  ].filter(Boolean).join("\n");
  const r = await vision(env, system, text, images);
  const ids = new Set(catalog.map((p) => p.id));
  const seen = new Set();
  return {
    resumen: String(r.resumen || "").slice(0, 400),
    sugerencias: (Array.isArray(r.sugerencias) ? r.sugerencias : [])
      .filter((s) => s && ids.has(String(s.id)) && !seen.has(String(s.id)) && seen.add(String(s.id)))
      .slice(0, 8)
      .map((s) => ({ id: String(s.id), por_que: String(s.por_que || "").slice(0, 160) })),
    frescos: (Array.isArray(r.frescos) ? r.frescos : []).slice(0, 10).map((f) => ({
      producto: String(f.producto || "").slice(0, 60),
      dias: Math.max(0, Math.min(30, Math.round(Number(f.dias) || 0))),
      consejo: String(f.consejo || "").slice(0, 160),
    })).filter((f) => f.producto),
  };
}

async function inventario(env, body) {
  const images = cleanImages(body.images);
  const catalog = cleanCatalog(body.catalog);
  const system = "Eres el ayudante de inventario de un colmado dominicano. Cuentas mercancía en fotos de estantes, neveras, cajas y pacas. Respondes SOLO con JSON válido, sin texto extra.";
  const text = [
    "Cuenta las unidades que se ven de cada producto. Si varias fotos muestran el mismo estante, no cuentes dos veces lo mismo.",
    "Relaciona cada producto con este catálogo (usa su id). Los nombres del catálogo pueden ser genéricos: una Coca-Cola, una Pepsi o un Country Club cuentan como «Refresco»; una Presidente como «Cerveza»; cualquier marca de agua como «Agua».",
    "Lista TODO lo que se ve, aunque no esté en el catálogo (en ese caso id null). Nunca devuelvas una lista vacía si la foto muestra mercancía.",
    "Si no se puede contar bien (tapado, borroso, cajas cerradas), pon seguro:false y estima con prudencia. No inventes productos que no se ven.",
    "Catálogo (id | producto | unidad):",
    ...catalog.map((p) => `${p.id} | ${p.n} | ${p.u}`),
    'Formato exacto: {"items":[{"id":"p1","nombre":"Arroz","cantidad":12,"seguro":true}],"nota":"frase corta"}',
  ].join("\n");
  const r = await vision(env, system, text, images);
  const ids = new Set(catalog.map((p) => p.id));
  return {
    nota: String(r.nota || "").slice(0, 300),
    items: (Array.isArray(r.items) ? r.items : []).slice(0, 80).map((i) => ({
      id: ids.has(String(i.id)) ? String(i.id) : null,
      nombre: String(i.nombre || "").slice(0, 60),
      cantidad: Math.max(0, Math.min(9999, Math.round(Number(i.cantidad) || 0))),
      seguro: i.seguro !== false,
    })).filter((i) => i.nombre || i.id),
  };
}


// ---------- Tiendas reales (pilotos) ----------
// Datos guardados en KV (binding TIENDAS). Solo el dueño, con su PIN, puede leer el fiao/ventas y guardar cambios.
const REG = {"los-muchachos": {"name": "Colmado Los Muchachos", "barrio": "Bella Vista, Santo Domingo", "h": "4c9c7bb8c8b52fcc47ebc8371c3a4460cb1c4d2773851a5e557becfa0a5f39b4", "wa": "809-530-4923"}, "victoria": {"name": "Colmado Victoria", "barrio": "Bella Vista, Santo Domingo", "h": "1f1e3cc2803b2561ca37cb263ba0cd8abc5e5c82b17b3c4b10b23b9211d175d8", "wa": "809-535-5055"}};
const PUBLIC_KEYS = ["name","barrio","address","hours","open","delivery","fee","wa","voice","products","iceAmts","pok"];
async function sha(s){const b=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s));return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("")}
async function checkPin(slug,pin){const r=REG[slug];if(!r)return false;return (await sha(`kolmado:${slug}:${String(pin||"")}`))===r.h}
const slugOf=(s)=>String(s||"").toLowerCase().replace(/[^a-z0-9-]/g,"").slice(0,60);
async function tiendas(request, env, url){
  if(!env.TIENDAS) throw new Error("Almacenamiento no disponible.");
  if(url.pathname==="/api/tienda" && request.method==="GET"){
    const slug=slugOf(url.searchParams.get("c"));
    if(!REG[slug]) return json({error:"Colmado no encontrado."},404);
    const doc=await env.TIENDAS.get("t:"+slug,"json");
    const pub={};if(doc)PUBLIC_KEYS.forEach(k=>{if(doc[k]!==undefined)pub[k]=doc[k]});
    return json({exists:!!doc,reg:{name:REG[slug].name,barrio:REG[slug].barrio,wa:REG[slug].wa||""},data:doc?pub:null});
  }
  if(url.pathname==="/api/panel" && request.method==="POST"){
    const body=await request.json().catch(()=>({}));
    const slug=slugOf(body.c);
    const ip=request.headers.get("cf-connecting-ip")||"x",lk="lock:"+slug+":"+ip;
    const fails=+(await env.TIENDAS.get(lk))||0;
    if(fails>=8) return json({error:"Demasiados intentos. Espera 15 minutos y prueba otra vez."},429);
    if(!(await checkPin(slug,body.pin))){await env.TIENDAS.put(lk,String(fails+1),{expirationTtl:900});return json({error:"PIN incorrecto."},401)}
    if(body.pedidos){
      const ls=await env.TIENDAS.list({prefix:"o:"+slug+":",limit:200});
      const keys=ls.keys.map(k=>k.name).sort().reverse().slice(0,40);
      const out=[];for(const k of keys){const v=await env.TIENDAS.get(k,"json");if(v)out.push({...v,k})}
      return json({ok:true,pedidos:out});
    }
    if(body.estado&&typeof body.k==="string"&&body.k.startsWith("o:"+slug+":")){
      const v=await env.TIENDAS.get(body.k,"json");if(!v)return json({error:"Pedido no encontrado."},404);
      v.estado=String(body.estado).slice(0,12);await env.TIENDAS.put(body.k,JSON.stringify(v),{expirationTtl:ORDER_TTL});
      return json({ok:true});
    }
    if(body.data===undefined){const doc=await env.TIENDAS.get("t:"+slug,"json");return json({ok:true,data:doc})}
    const raw=JSON.stringify(body.data||{});
    if(raw.length>8_000_000) throw new Error("Demasiadas fotos: borra algunas e intenta otra vez.");
    const data=JSON.parse(raw);delete data.pin;
    await env.TIENDAS.put("t:"+slug,JSON.stringify(data));
    return json({ok:true});
  }
  if(url.pathname==="/api/pedido" && request.method==="POST"){
    const body=await request.json().catch(()=>({}));
    const slug=slugOf(body.c);
    if(!REG[slug]) return json({error:"Colmado no encontrado."},404);
    const str=(v,n)=>String(v==null?"":v).slice(0,n);
    const items=(Array.isArray(body.items)?body.items:[]).slice(0,40).map(i=>({id:str(i.id,40),n:str(i.n,80),q:Math.max(1,Math.min(999,Math.round(+i.q)||1)),amt:Math.max(0,Math.min(100000,+i.amt||0)),tot:Math.max(0,Math.min(1e6,+i.tot||0))})).filter(i=>i.n);
    if(!items.length) return json({error:"Pedido vacío."},400);
    const o={t:new Date().toISOString(),name:str(body.name,60),mode:body.mode==="pick"?"pick":"del",when:str(body.when,40),addr:str(body.addr,160),note:str(body.note,200),total:Math.max(0,Math.min(1e7,+body.total||0)),items,estado:"nuevo"};
    await env.TIENDAS.put("o:"+slug+":"+Date.now()+Math.random().toString(36).slice(2,6),JSON.stringify(o),{expirationTtl:ORDER_TTL});
    return json({ok:true});
  }
  return json({error:"Ruta no encontrada."},404);
}
const ORDER_TTL=14*24*3600;

// ---------- Vista previa del link (WhatsApp) y app instalable por colmado ----------
async function colmadoName(env,slug){if(!REG[slug])return null;let doc=null;try{doc=env.TIENDAS&&await env.TIENDAS.get("t:"+slug,"json")}catch(e){}return{name:(doc&&doc.name)||REG[slug].name,barrio:(doc&&doc.barrio)||REG[slug].barrio}}
async function pageWithPreview(request,env,url){
  const res=await env.ASSETS.fetch(request);
  if(res.status!==200||!(res.headers.get("content-type")||"").includes("text/html"))return res;
  const slug=slugOf(url.searchParams.get("c")),qn=(url.searchParams.get("n")||"").trim().slice(0,40),qz=(url.searchParams.get("z")||"").trim().slice(0,40);
  let info=null;
  if(qn)info={name:qn,barrio:qz?qz+", Santo Domingo":""};else if(slug)info=await colmadoName(env,slug);
  if(!info)return res;
  const title=info.name,desc="Haga su pedido desde el celular"+(info.barrio?" · "+info.barrio:"")+".",img=url.origin+"/kolmado-og.png";
  const man="/manifest.webmanifest"+(slug&&!qn?"?c="+slug:"");
  return new HTMLRewriter()
    .on("title",{element(e){e.setInnerContent(title)}})
    .on('meta[property="og:title"]',{element(e){e.setAttribute("content",title)}})
    .on('meta[property="og:description"]',{element(e){e.setAttribute("content",desc)}})
    .on('meta[property="og:image"]',{element(e){e.setAttribute("content",img)}})
    .on('link[rel="manifest"]',{element(e){e.setAttribute("href",man)}})
    .transform(res);
}
async function manifestFor(env,url){
  const slug=slugOf(url.searchParams.get("c"));const info=slug?await colmadoName(env,slug):null;
  const m={name:info?info.name:"Kolmado",short_name:info?info.name.replace(/^colmado\s+/i,"").slice(0,12):"Kolmado",start_url:info?"/colmado/?c="+slug+"#panel":"/",scope:"/",display:"standalone",background_color:"#fff8e6",theme_color:"#1747b8",lang:"es-DO",
    icons:[{src:"/icon-192.png",sizes:"192x192",type:"image/png"},{src:"/icon-512.png",sizes:"512x512",type:"image/png",purpose:"any maskable"}]};
  return new Response(JSON.stringify(m),{headers:{"content-type":"application/manifest+json","cache-control":"no-store"}});
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/manifest.webmanifest" && url.searchParams.get("c")) return manifestFor(env, url);
    if (url.pathname === "/colmado/" || url.pathname === "/colmado/index.html") return pageWithPreview(request, env, url);
    if (url.pathname === "/api/tienda" || url.pathname === "/api/panel" || url.pathname === "/api/pedido") {
      try { return await tiendas(request, env, url); }
      catch (e) { return json({ error: String((e && e.message) || e).slice(0, 200) }, 400); }
    }
    if (url.pathname.startsWith("/api/")) {
      if (request.method !== "POST") return json({ error: "Usa POST." }, 405);
      if (!env.AI) return json({ error: "La IA no está conectada todavía." }, 503);
      try {
        const body = await request.json();
        if (url.pathname === "/api/despensa") return json(await despensa(env, body));
        if (url.pathname === "/api/inventario") return json(await inventario(env, body));
        return json({ error: "No existe." }, 404);
      } catch (e) {
        return json({ error: String((e && e.message) || e).slice(0, 200) }, 400);
      }
    }
    return env.ASSETS.fetch(request);
  },
};
