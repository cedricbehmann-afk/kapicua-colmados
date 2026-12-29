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


// ---------- Tiendas reales ----------
// Todo vive en D1 (binding DB): datos del colmado, fotos, pedidos y PIN. KV (TIENDAS) solo se lee una vez,
// para traer lo que había antes. Los precios y los totales de los pedidos se recalculan aquí, nunca se le creen al navegador.
const REG = {"los-muchachos": {"name": "Colmado Los Muchachos", "barrio": "Bella Vista, Santo Domingo", "wa": "809-530-4923"}, "victoria": {"name": "Colmado Victoria", "barrio": "Bella Vista, Santo Domingo", "wa": "809-535-5055"}};
const PUBLIC_KEYS = ["name","barrio","address","hours","h1","h2","ext","open","delivery","fee","wa","products","iceAmts","pok"];
const ORDER_DAYS = 45;
const DAY = 86400000;
async function sha(s){const b=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s));return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("")}
const slugOf=(s)=>String(s||"").toLowerCase().replace(/[^a-z0-9-]/g,"").slice(0,60);
const known=(slug)=>Object.hasOwn(REG,slug);
const str=(v,n)=>String(v==null?"":v).slice(0,n).trim();
const num=(v,max)=>Math.max(0,Math.min(max,+v||0));

// Límite de intentos por clave (PIN malos, pedidos, uso de la IA).
async function hit(env,k,secs){
  const now=Date.now();
  const r=await env.DB.prepare("INSERT INTO limites(k,n,exp) VALUES(?1,1,?2) ON CONFLICT(k) DO UPDATE SET n=CASE WHEN exp<?3 THEN 1 ELSE n+1 END, exp=CASE WHEN exp<?3 THEN ?2 ELSE exp END RETURNING n").bind(k,now+secs*1000,now).first();
  return r?r.n:1;
}
async function tries(env,k){const r=await env.DB.prepare("SELECT n FROM limites WHERE k=? AND exp>?").bind(k,Date.now()).first();return r?r.n:0}
const ipOf=(req)=>req.headers.get("cf-connecting-ip")||"x";

async function pinOk(env,slug,pin){
  pin=String(pin||"");
  // Los PIN viven solo en la base de datos, nunca en el código. Sin cuenta creada, nadie entra.
  const c=await env.DB.prepare("SELECT salt,h FROM cuentas WHERE slug=?").bind(slug).first();
  return !!c&&(await sha(`${c.salt}:${slug}:${pin}`))===c.h;
}

// Las fotos salen del documento y se guardan aparte: la página del cliente carga liviana.
const IMG=/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;
async function sacarFotos(env,slug,data){
  const nuevas=[],st=[];
  const own=(u)=>typeof u==="string"&&/^\/api\/foto\?c=[a-z0-9-]+&i=[a-f0-9]{24}$/.test(u);
  for(const [tipo,list] of [["p",data.products],["m",data.mov]]){
    for(const x of Array.isArray(list)?list:[]){
      if(!x||!x.img)continue;
      const m=typeof x.img==="string"&&x.img.length<MAX_IMAGE_CHARS&&IMG.exec(x.img);
      if(m){const id=(await sha(x.img)).slice(0,24),url=`/api/foto?c=${slug}&i=${id}`;
        st.push(env.DB.prepare("INSERT OR IGNORE INTO fotos(slug,id,mime,data) VALUES(?,?,?,?)").bind(slug,id,m[1],m[2]));
        nuevas.push([tipo,x.id,url]);x.img=url}
      else if(!own(x.img))x.img=null;
    }
  }
  for(let i=0;i<st.length;i+=20)await env.DB.batch(st.slice(i,i+20));
  return nuevas;
}
async function leerDoc(env,slug){
  const r=await env.DB.prepare("SELECT rev,data FROM docs WHERE slug=?").bind(slug).first();
  if(r)return{rev:r.rev,data:JSON.parse(r.data)};
  const old=env.TIENDAS?await env.TIENDAS.get("t:"+slug,"json"):null;
  if(!old)return null;
  delete old.pin;await sacarFotos(env,slug,old);
  await env.DB.prepare("INSERT OR IGNORE INTO docs(slug,rev,data,upd) VALUES(?,1,?,?)").bind(slug,JSON.stringify(old),Date.now()).run();
  return leerDoc(env,slug);
}

const verPedido=(r)=>({...JSON.parse(r.data),k:r.k,estado:r.estado,reg:!!r.reg});
const NUM=(k)=>k.replace(/[^a-z0-9]/gi,"").slice(0,4).toUpperCase();
const ESTADOS={nuevo:["aceptado","camino","listo","entregado","no","cancelado"],aceptado:["camino","listo","entregado","no"],listo:["entregado","no"],camino:["entregado","devuelto","aceptado"],devuelto:["aceptado","camino","entregado","no"],entregado:["nuevo","aceptado","camino","listo","devuelto"],no:["nuevo","aceptado","listo","devuelto"],cancelado:[]};
// Cambia el estado solo si nadie lo cambió antes (dueño, cliente y delivery pueden tocar a la vez).
async function mover(env,slug,k,de,a,extra,reg,guard){
  const r=await env.DB.prepare("SELECT * FROM pedidos WHERE slug=? AND k=?").bind(slug,k).first();
  if(!r)return json({error:"Pedido no encontrado."},404);
  const o=verPedido(r);
  if(guard&&!guard(o))return json({error:"Ese pedido lo tiene otra persona.",pedido:o},409);
  if((de&&r.estado!==de)||!(ESTADOS[r.estado]||[]).includes(a))return json({error:"Ese pedido ya cambió.",pedido:o},409);
  const d=JSON.parse(r.data);Object.assign(d,extra||{});d.h={...(d.h||{}),[a]:Date.now()};
  const u=await env.DB.prepare("UPDATE pedidos SET estado=?,reg=?,data=? WHERE slug=? AND k=? AND estado=? AND data=?").bind(a,reg?1:0,JSON.stringify(d),slug,k,r.estado,r.data).run();
  if(!u.meta.changes)return json({error:"Ese pedido ya cambió. Mira otra vez."},409);
  return json({ok:true,pedido:{...d,k,estado:a,reg:!!reg}});
}

async function tienda(request,env,url){
  const slug=slugOf(url.searchParams.get("c"));
  if(!known(slug))return json({error:"Colmado no encontrado."},404);
  const doc=await leerDoc(env,slug);
  const pub={};if(doc)PUBLIC_KEYS.forEach(k=>{if(doc.data[k]!==undefined)pub[k]=doc.data[k]});
  if(pub.products)pub.products=pub.products.map(({stock,...p})=>p);
  return json({exists:!!doc,reg:{name:REG[slug].name,barrio:REG[slug].barrio,wa:REG[slug].wa||""},data:doc?pub:null});
}

async function foto(env,url){
  const r=await env.DB.prepare("SELECT mime,data FROM fotos WHERE slug=? AND id=?").bind(slugOf(url.searchParams.get("c")),str(url.searchParams.get("i"),24)).first();
  if(!r)return new Response("",{status:404});
  return new Response(Uint8Array.from(atob(r.data),c=>c.charCodeAt(0)),{headers:{"content-type":r.mime,"cache-control":"public, max-age=31536000, immutable","x-content-type-options":"nosniff"}});
}

async function panel(request,env){
  const body=await request.json().catch(()=>({}));
  const slug=slugOf(body.c);
  if(!known(slug))return json({error:"Colmado no encontrado."},404);
  const lk="pin:"+slug+":"+ipOf(request),lg="pin:"+slug;
  if(await tries(env,lk)>=8||await tries(env,lg)>=60)return json({error:"Demasiados intentos. Espera 15 minutos y prueba otra vez."},429);
  if(!(await pinOk(env,slug,body.pin))){await hit(env,lk,900);await hit(env,lg,900);return json({error:"PIN incorrecto."},401)}

  if(body.nuevoPin!==undefined){
    const p=String(body.nuevoPin);
    if(!/^\d{4,6}$/.test(p))return json({error:"El PIN tiene que ser de 4 a 6 números."},400);
    const salt=crypto.randomUUID();
    await env.DB.prepare("INSERT INTO cuentas(slug,salt,h) VALUES(?1,?2,?3) ON CONFLICT(slug) DO UPDATE SET salt=?2,h=?3,inicial=0").bind(slug,salt,await sha(`${salt}:${slug}:${p}`)).run();
    return json({ok:true});
  }
  if(body.pedidos){
    const rs=await env.DB.prepare("SELECT * FROM pedidos WHERE slug=? AND t>? ORDER BY t DESC LIMIT 150").bind(slug,Date.now()-3*DAY).all();
    // Lo entregado por el delivery que todavía no está en las ventas, aunque sea de hace días.
    const pend=await env.DB.prepare("SELECT * FROM pedidos WHERE slug=? AND estado='entregado' AND reg=0 AND t<=? LIMIT 50").bind(slug,Date.now()-3*DAY).all();
    const d=await env.DB.prepare("SELECT rev FROM docs WHERE slug=?").bind(slug).first();
    return json({ok:true,rev:d?d.rev:0,pedidos:[...rs.results,...pend.results].map(verPedido)});
  }
  if(body.registrar){
    const u=await env.DB.prepare("UPDATE pedidos SET reg=1 WHERE slug=? AND k=? AND estado='entregado' AND reg=0").bind(slug,str(body.registrar,60)).run();
    return json({ok:!!u.meta.changes});
  }
  if(body.estado){
    const extra={};if(body.pago)extra.pago=str(body.pago,20);if(body.motivo)extra.motivo=str(body.motivo,80);
    return mover(env,slug,str(body.k,60),str(body.de,12),str(body.estado,12),extra,!!body.reg);
  }
  if(body.data===undefined){
    const doc=await leerDoc(env,slug);
    const c=await env.DB.prepare("SELECT inicial FROM cuentas WHERE slug=?").bind(slug).first();
    return json({ok:true,rev:doc?doc.rev:0,data:doc?doc.data:null,cambiarPin:!!(c&&c.inicial)});
  }
  const data=body.data;
  if(!data||typeof data!=="object"||!Array.isArray(data.products))return json({error:"Datos no válidos."},400);
  delete data.pin;
  const rev=Math.max(0,Math.round(+body.rev||0));
  const fotos=await sacarFotos(env,slug,data);
  const raw=JSON.stringify(data);
  if(raw.length>1_800_000)return json({error:"Hay demasiados datos guardados. Escríbele a Kapicua."},413);
  const now=Date.now();
  const u=rev===0
    ?await env.DB.prepare("INSERT OR IGNORE INTO docs(slug,rev,data,upd) VALUES(?,1,?,?)").bind(slug,raw,now).run()
    :await env.DB.prepare("UPDATE docs SET rev=rev+1,data=?,upd=? WHERE slug=? AND rev=?").bind(raw,now,slug,rev).run();
  if(!u.meta.changes){const doc=await leerDoc(env,slug);return json({error:"conflicto",rev:doc.rev,data:doc.data},409)}
  return json({ok:true,rev:rev+1,fotos});
}

async function pedido(request,env,url){
  if(request.method==="GET"){
    const slug=slugOf(url.searchParams.get("c"));
    const r=await env.DB.prepare("SELECT * FROM pedidos WHERE slug=? AND k=?").bind(slug,str(url.searchParams.get("k"),60)).first();
    if(!r)return json({error:"Pedido no encontrado."},404);
    const o=verPedido(r);
    return json({estado:o.estado,mode:o.mode,total:o.total,t:o.t,dn:o.dn||"",motivo:o.motivo||"",h:o.h||{}});
  }
  const body=await request.json().catch(()=>({}));
  const slug=slugOf(body.c);
  if(!known(slug))return json({error:"Colmado no encontrado."},404);
  if(body.cancelar)return mover(env,slug,str(body.cancelar,60),"nuevo","cancelado");
  const k=/^[a-z0-9]{20,32}$/.test(body.k||"")?body.k:crypto.randomUUID().replace(/-/g,"").slice(0,24);
  if(await hit(env,"ped:"+ipOf(request),600)>12)return json({error:"Demasiados pedidos seguidos. Llama al colmado."},429);
  const doc=await leerDoc(env,slug),D=doc&&doc.data,cat=new Map(((D&&D.products)||[]).map(p=>[p.id,p]));
  const items=(Array.isArray(body.items)?body.items:[]).slice(0,60).map(i=>{
    const p=cat.get(String(i.id)),q=Math.max(1,Math.min(999,Math.round(+i.q)||1)),peso=!!i.amt;
    const amt=peso?num(i.amt,5000):0;
    const u=peso?amt:p?(p.o&&p.o<p.p?p.o:p.p):num(i.tot,1e6)/q;
    return{id:str(i.id,40),n:str(i.n,80),q,amt,tot:Math.round(u*q),...(p&&p.alc?{alc:true}:{})};
  }).filter(i=>i.n);
  if(!items.length)return json({error:"Pedido vacío."},400);
  const mode=body.mode==="pick"?"pick":"del";
  const fee=mode==="del"?num(D?D.fee:body.fee,5000):0;
  const total=items.reduce((s,i)=>s+i.tot,0)+fee;
  const lat=+body.lat,lng=+body.lng,geo=body.lat!=null&&body.lng!=null&&Math.abs(lat)<=90&&Math.abs(lng)<=180;
  const pay=body.pay==="transf"?"transf":"efectivo",cash=pay==="efectivo"?num(body.cash,100000):0;
  const o={t:new Date().toISOString(),num:NUM(k),name:str(body.name,60),tel:str(body.tel,20).replace(/[^\d+ -]/g,""),mode,when:str(body.when,40),addr:str(body.addr,160),...(geo?{lat,lng}:{}),note:str(body.note,200),pay,cash:cash>=total?cash:0,fee,total,items,...(items.some(i=>i.alc)?{alc:true}:{})};
  const now=Date.now();
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO pedidos(slug,k,t,estado,reg,data) VALUES(?,?,?,'nuevo',0,?)").bind(slug,k,now,JSON.stringify(o)),
    env.DB.prepare("DELETE FROM pedidos WHERE t<?").bind(now-ORDER_DAYS*DAY),
    env.DB.prepare("DELETE FROM limites WHERE exp<?").bind(now),
  ]);
  return json({ok:true,k,num:o.num,total});
}

// Espacio del delivery: entra con su link personal (token), sin PIN. Solo ve los pedidos a domicilio.
async function delivery(request,env){
  const body=await request.json().catch(()=>({}));
  const slug=slugOf(body.c);
  if(!known(slug))return json({error:"Colmado no encontrado."},404);
  const lk="dlv:"+ipOf(request);
  if(await tries(env,lk)>=20)return json({error:"Demasiados intentos. Espera un rato."},429);
  const doc=await leerDoc(env,slug),D=doc&&doc.data;
  const tk=String(body.tk||""),yo=tk.length>=20&&((D&&D.deliv)||[]).find(x=>x&&x.tk===tk);
  if(!yo){await hit(env,lk,900);return json({error:"Este link ya no sirve. Pídele uno nuevo al colmado."},401)}
  const k=str(body.k,60),mio=(o)=>o.did===yo.id;
  if(body.accion==="tomar")return mover(env,slug,k,"aceptado","camino",{did:yo.id,dn:yo.n},false,o=>o.mode==="del");
  if(body.accion==="soltar")return mover(env,slug,k,"camino","aceptado",{did:"",dn:""},false,mio);
  if(body.accion==="entregado")return mover(env,slug,k,"camino","entregado",{pago:body.pago==="transf"?"transf":"efectivo"},false,mio);
  if(body.accion==="devuelto")return mover(env,slug,k,"camino","devuelto",{motivo:str(body.motivo,80)},false,mio);
  const rs=await env.DB.prepare("SELECT * FROM pedidos WHERE slug=? AND t>? AND estado IN ('aceptado','camino','entregado','devuelto') ORDER BY t").bind(slug,Date.now()-2*DAY).all();
  const L=rs.results.map(verPedido).filter(o=>o.mode==="del"&&(o.estado==="aceptado"||mio(o)));
  return json({ok:true,yo:{id:yo.id,n:yo.n},colmado:{name:D.name,wa:D.wa||"",address:D.address||""},pedidos:L.map(({reg,...o})=>o)});
}

async function tiendas(request, env, url){
  if(!env.DB) throw new Error("Almacenamiento no disponible.");
  const post=request.method==="POST";
  if(url.pathname==="/api/tienda"&&!post)return tienda(request,env,url);
  if(url.pathname==="/api/foto"&&!post)return foto(env,url);
  if(url.pathname==="/api/pedido")return pedido(request,env,url);
  if(url.pathname==="/api/panel"&&post)return panel(request,env);
  if(url.pathname==="/api/delivery"&&post)return delivery(request,env);
  return json({error:"Ruta no encontrada."},404);
}

// ---------- Vista previa del link (WhatsApp) y app instalable por colmado ----------
async function colmadoName(env,slug){if(!known(slug))return null;let doc=null;try{const d=env.DB&&await leerDoc(env,slug);doc=d&&d.data}catch(e){}return{name:(doc&&doc.name)||REG[slug].name,barrio:(doc&&doc.barrio)||REG[slug].barrio}}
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
  const m={name:info?info.name:"Kolmado",short_name:info?info.name.replace(/^colmado\s+/i,"").slice(0,12):"Kolmado",start_url:info?"/colmado/?c="+slug+(url.searchParams.get("p")?"#panel":"#tienda"):"/",scope:"/",display:"standalone",background_color:"#fff8e6",theme_color:"#1747b8",lang:"es-DO",
    icons:[{src:"/icon-192.png",sizes:"192x192",type:"image/png"},{src:"/icon-512.png",sizes:"512x512",type:"image/png",purpose:"any maskable"}]};
  return new Response(JSON.stringify(m),{headers:{"content-type":"application/manifest+json","cache-control":"no-store"}});
}

export default {
  async fetch(request, env) {
    // Prueba de propiedad para Google Search Console. No borrar.
    if (new URL(request.url).pathname === "/googlefe5bec1a66687c77.html") return new Response("google-site-verification: googlefe5bec1a66687c77.html", { headers: { "content-type": "text/html; charset=utf-8" } });
    const url = new URL(request.url);
    if (url.pathname === "/manifest.webmanifest" && url.searchParams.get("c")) return manifestFor(env, url);
    if (url.pathname === "/colmado/" || url.pathname === "/colmado/index.html") return pageWithPreview(request, env, url);
    if (["/api/tienda","/api/panel","/api/pedido","/api/delivery","/api/foto"].includes(url.pathname)) {
      try { return await tiendas(request, env, url); }
      catch (e) { return json({ error: String((e && e.message) || e).slice(0, 200) }, 400); }
    }
    if (url.pathname.startsWith("/api/")) {
      if (request.method !== "POST") return json({ error: "Usa POST." }, 405);
      if (!env.AI) return json({ error: "La IA no está conectada todavía." }, 503);
      try {
        if (env.DB && await hit(env, "ia:" + ipOf(request), 3600) > 30) return json({ error: "Ya usaste mucho esta función. Prueba en una hora." }, 429);
        const body = await request.json();
        if (url.pathname === "/api/despensa") return json(await despensa(env, body));
        if (url.pathname === "/api/inventario") return json(await inventario(env, body));
        return json({ error: "No existe." }, 404);
      } catch (e) {
        return json({ error: String((e && e.message) || e).slice(0, 200) }, 400);
      }
    }
    // Link corto para el QR: kolmado.kapicua.company/victoria
    const corto = url.pathname.replace(/^\/|\/$/g, "");
    if (known(corto)) return Response.redirect(url.origin + "/colmado/?c=" + corto + "#tienda", 302);
    return env.ASSETS.fetch(request);
  },
};
