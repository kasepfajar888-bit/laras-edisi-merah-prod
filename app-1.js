

/* ============================================================
   RAWSTATE — versi PRODUKSI: etalase yang sama, data hidup di
   server (API /api). Keranjang tetap lokal; produk, pesanan, akun,
   dan pengaturan dibaca/ditulis lewat API. PIN admin & password
   tidak pernah disimpan di client.
   ============================================================ */
var LS={cart:'laras_merahprod_cart',token:'laras_merahprod_token',refs:'laras_merahprod_refs',adminSession:'laras_merahprod_adminsession'};
var ADMIN_WA='6285863929641';
function rp(n){return 'Rp '+Number(n||0).toLocaleString('id-ID')}
function esc(s){return String(s==null?'':s).replace(/[&<>\"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',"'":'&#39;'}[c]})}
/* safeImg: allow only image URLs that cannot break out of an <img src> —
 * data:image/*, same-origin/relative paths, https: URLs. Anything else
 * (javascript:, data:text/html, protocol-relative, other schemes) -> ''. */
function safeImg(u){var s=String(u==null?'':u).trim();if(!s)return '';if(/^data:image\/(png|jpe?g|gif|webp|svg\+xml);/i.test(s))return s;if(/^https:\/\//i.test(s))return s;if(/^[a-z][a-z0-9+.-]*:/i.test(s))return '';if(s.indexOf('//')===0)return '';return s}
function load(k,d){try{var v=localStorage.getItem(k);return v?JSON.parse(v):d}catch(e){return d}}
function save(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}}
function normPhone(p){var d=String(p||'').replace(/\D/g,'');if(d.indexOf('62')===0)d='0'+d.slice(2);return d}

/* ============ KONSTANTA TOKO ============ */
var COURIERS=[['jne','JNE REG'],['jnt','J&T Express'],['anteraja','AnterAja'],['sicepat','SiCepat']];
var COURIER_LABEL={jne:'JNE REG',jnt:'J&T Express',anteraja:'AnterAja',sicepat:'SiCepat'};
var ZONES=['jawa','sumatra','kalimantan','sulawesi','bali_nt','papua_maluku'];
var ZONE_LABELS={jawa:'Jawa',sumatra:'Sumatra',kalimantan:'Kalimantan',sulawesi:'Sulawesi',bali_nt:'Bali & Nusa Tenggara',papua_maluku:'Papua & Maluku'};
var DEFAULT_RATES={jne:{jawa:10000,sumatra:18000,kalimantan:25000,sulawesi:27000,bali_nt:16000,papua_maluku:55000},jnt:{jawa:9000,sumatra:17000,kalimantan:24000,sulawesi:26000,bali_nt:15000,papua_maluku:52000},anteraja:{jawa:9500,sumatra:17500,kalimantan:24500,sulawesi:26500,bali_nt:15500,papua_maluku:54000},sicepat:{jawa:11000,sumatra:19000,kalimantan:26000,sulawesi:28000,bali_nt:17000,papua_maluku:58000}};
var PAY_LABELS={transfer:'Transfer Bank',dana:'DANA',ovo:'OVO',gopay:'GoPay',qris:'QRIS',cod:'COD'};
var PAY_KEYS={'Transfer Bank':'transfer','DANA':'dana','OVO':'ovo','GoPay':'gopay','QRIS':'qris'};
var STATUS_ID={baru:'Baru',diproses:'Diproses',dikirim:'Dikirim',selesai:'Selesai',batal:'Batal'};
var PAYSTATUS_ID={belum_bayar:'Belum Bayar',menunggu_verifikasi:'Menunggu Verifikasi',dibayar:'Lunas',bayar_di_tempat:'Bayar di Tempat'};

/* ============ STATE ============ */
var products=[],srvProducts=[],orders=[],ratings=[],buyers=[],adminOrders=[],srvJournals=[];
var flashSale=[],serverOffset=0;
var shipCfg={originCity:'Bandung, Jawa Barat',freeThreshold:300000,rates:JSON.parse(JSON.stringify(DEFAULT_RATES))};
var payCfg={transfer:'',dana:'',ovo:'',gopay:'',qris:'',deadlineHours:24,deadlineMinutes:0,deadlineSeconds:0};
var cart=load(LS.cart,[]);
try{localStorage.removeItem(LS.token);localStorage.removeItem(LS.adminSession)}catch(e){}
var token=/(?:^|;\s*)rs_buyer_flag=1/.test(document.cookie||'')?1:null; var me=null;
var adminPin='',adminAuthed=false,adminEmail='';
var pendingReg=null,pendingForgot=null,lastOtpSentAt=0;
var lastOrder=null;

/* Helper API: token sesi + PIN admin dikirim sebagai header. */
function api(path,opts){
  opts=opts||{};
  var headers={'Content-Type':'application/json'};
  if(opts.adminPin)headers['x-admin-pin']=opts.adminPin;
  return fetch('/api/'+path,{method:opts.method||(opts.body?'POST':'GET'),headers:headers,body:opts.body?JSON.stringify(opts.body):undefined})
  .then(function(r){return r.json().catch(function(){return {ok:false,error:'Respons server tidak valid.'};}).then(function(j){if(!r.ok||j.ok===false)throw new Error(j.error||('HTTP '+r.status));return j;});});
}
function toast(msg){var t=document.getElementById('toast');t.textContent=msg;t.classList.add('show');setTimeout(function(){t.classList.remove('show')},2600)}

/* ============ PEMETAAN DATA SERVER <-> TAMPILAN ============ */
function imgUrl(k){if(!k)return '';if(k.indexOf('data:')===0||k.indexOf('upload:')===0)return k.replace(/^upload:/,'');return k}
function mapProduct(p){
  var stock={};(p.variants||[]).forEach(function(v){stock[v.color+'|'+v.size]=v.stock});
  var cp={};Object.keys(p.colorPhotos||{}).forEach(function(c){cp[c]=imgUrl(p.colorPhotos[c])});
  return {id:p.id,_srv:p,name:p.name,price:p.price,originalPrice:p.originalPrice,description:p.description||'',category:p.category||'',img:imgUrl(p.imageKey),colorPhotos:cp,gallery:(p.gallery||[]).map(function(g){return imgUrl(g)}),sizes:(p.sizes||[]).slice(),colors:(p.colors||[]).map(function(c){return c.name}),weight:p.weightGrams||500,stock:stock,featured:('featured' in p)?!!p.featured:!!p.isFlashSale,isFlashSale:!!p.isFlashSale};
}
function setSrvProducts(list){srvProducts=list||[];products=srvProducts.map(mapProduct)}
/* ============ FLASH SALE (harga efektif) ============
 * Aturan promo dari server (bootstrap/admin state). Harga dasar produk
 * tidak berubah; harga tampil = harga efektif selama jadwal aktif dan
 * kuota promo belum habis. Server menghitung ulang saat checkout —
 * tampilan ini cerminan rumus server (api/_lib/flashsale.js). */
function nowSrv(){return Date.now()+serverOffset}
function setFlash(j){if(j&&Array.isArray(j.flashSale))flashSale=j.flashSale;if(j&&j.serverNow)serverOffset=j.serverNow-Date.now()}
function flashRemaining(r){return (r.stockLimit===null||r.stockLimit===undefined)?null:Math.max(0,r.stockLimit-(r.sold||0))}
function effInfo(p){
  if(!p)return null;var now=nowSrv(),best=null;
  flashSale.forEach(function(r){
    if(!r||r.enabled===false||!(r.startsAt<=now&&now<r.endsAt))return;
    if(r.scope==='product'&&Number(r.productId)!==Number(p.id))return;
    var rem=flashRemaining(r);if(rem!==null&&rem<=0)return;
    var price=null;
    if(r.salePrice!==null&&r.salePrice!==undefined)price=Math.round(Number(r.salePrice));
    else if(r.percent!==null&&r.percent!==undefined)price=Math.round(p.price*(100-Number(r.percent))/100);
    if(!(price>=1)||price>=p.price)return;
    var cand={rule:r,price:price,percent:Math.max(1,Math.round((1-price/p.price)*100)),remaining:rem,endsAt:r.endsAt};
    if(!best||cand.price<best.price||(cand.price===best.price&&r.scope==='product'&&best.rule.scope!=='product'))best=cand;
  });
  return best;
}
function effPrice(p){var e=effInfo(p);return e?e.price:p.price}
function fmtFlashCount(ms){
  if(ms<0)ms=0;var sec=Math.floor(ms/1000);
  var d=Math.floor(sec/86400),h=Math.floor(sec%86400/3600),m=Math.floor(sec%3600/60),x=sec%60;
  function pad(n){return (n<10?'0':'')+n}
  return (d>0?d+' hari ':'')+pad(h)+':'+pad(m)+':'+pad(x);
}
function renderFlashBar(){
  var bar=document.getElementById('flashBar');if(!bar)return;
  var now=nowSrv();
  var active=flashSale.filter(function(r){return r&&r.enabled!==false&&r.startsAt<=now&&now<r.endsAt&&flashRemaining(r)!==0});
  if(active.length){
    var maxPct=0,soonest=null;
    products.forEach(function(p){var e=effInfo(p);if(e&&e.percent>maxPct)maxPct=e.percent});
    active.forEach(function(r){if(!soonest||r.endsAt<soonest)soonest=r.endsAt});
    bar.innerHTML='FLASH SALE — diskon s/d '+maxPct+'%<span class="flash-count" data-flash-count="'+soonest+'">'+fmtFlashCount(soonest-now)+'</span>';
    bar.classList.remove('hidden');return;
  }
  var upcoming=flashSale.filter(function(r){return r&&r.enabled!==false&&r.startsAt>now}).sort(function(a,b){return a.startsAt-b.startsAt})[0];
  if(upcoming){
    bar.innerHTML='FLASH SALE berikutnya mulai dalam<span class="flash-count" data-flash-count="'+upcoming.startsAt+'">'+fmtFlashCount(upcoming.startsAt-now)+'</span>';
    bar.classList.remove('hidden');return;
  }
  bar.classList.add('hidden');bar.innerHTML='';
}
var flashSig='';
setInterval(function(){
  document.querySelectorAll('[data-flash-count]').forEach(function(el){
    el.textContent=fmtFlashCount(Number(el.getAttribute('data-flash-count'))-nowSrv());
  });
  var now=nowSrv();
  var sig=flashSale.map(function(r){return r.id+':'+(r.enabled!==false&&r.startsAt<=now&&now<r.endsAt&&flashRemaining(r)!==0?'1':'0')}).join(',');
  if(sig!==flashSig){flashSig=sig;if(products.length){renderProducts();renderCart();renderSummary();}}
},1000);
function prodById(id){return products.find(function(p){return String(p.id)===String(id)})}
function colorImg(p,color){return (p&&color&&p.colorPhotos&&p.colorPhotos[color])||(p?p.img:'')}
function hasZero(p){return Object.keys(p.stock).some(function(k){return p.stock[k]===0})}
function totalStock(p){return Object.keys(p.stock).reduce(function(a,k){return a+p.stock[k]},0)}
function mapOrder(o){
  return {id:o.number,_id:o.id,number:o.number,ts:o.createdAt,cancelledAt:o.cancelledAt||null,cancelReason:o.cancelReason||'',status:STATUS_ID[o.status]||o.status,statusKey:o.status,payStatus:PAYSTATUS_ID[o.paymentStatus]||o.paymentStatus,payStatusKey:o.paymentStatus,proof:o.proof||null,proofCheck:o.proofCheck||null,rejected:false,resi:o.resi||'',name:o.name,phone:o.phone,email:o.email||'',prov:o.province,city:o.city,dist:o.district,addr:o.address,postal:o.postal||'',courier:o.courierLabel||COURIER_LABEL[o.courier]||o.courier,courierKey:o.courier,pay:PAY_LABELS[o.paymentMethod]||o.paymentMethod,payKey:o.paymentMethod,items:(o.items||[]).map(function(it){var p=prodById(it.productId);return {productId:it.productId,name:it.name,color:it.color,size:it.size,qty:it.qty,price:it.price,img:p?colorImg(p,it.color):''}}),subtotal:o.subtotal,ship:o.shippingCost,total:o.total,freeShipping:!!o.freeShipping,buyerId:o.buyerId};
}
function mergeOrders(list){
  var prev={};orders.forEach(function(o){prev[o.number]=o});
  orders=(list||[]).map(function(raw){
    var m=mapOrder(raw);var old=prev[m.number];
    if(old&&m.payStatusKey==='belum_bayar'&&!m.proof&&old.payStatusKey==='menunggu_verifikasi')m.rejected=true;
    else if(old&&old.rejected&&m.payStatusKey==='belum_bayar')m.rejected=true;
    return m;
  });
}
function upsertOrder(raw){
  var m=mapOrder(raw);var i=orders.findIndex(function(x){return x.number===m.number});
  if(i>=0){if(orders[i].rejected&&m.payStatusKey==='belum_bayar')m.rejected=true;orders[i]=m}else orders.unshift(m);
  return m;
}
function orderById(id){return orders.find(function(o){return o.number===id||o.id===id})}
function rememberRef(number,phone){var refs=load(LS.refs,[]);if(!refs.some(function(r){return r.number===number}))refs.unshift({number:number,phone:phone});save(LS.refs,refs.slice(0,30))}
function refreshMyOrders(){
  if(token){return api('orders/mine').then(function(j){if(j.buyer)me=j.buyer;mergeOrders(j.orders||[]);}).catch(function(){});}
  var refs=load(LS.refs,[]);
  if(!refs.length){orders=[];return Promise.resolve();}
  return Promise.all(refs.map(function(r){return api('orders/track',{body:{number:r.number,phone:r.phone}}).then(function(j){return j.found?j.order:null;}).catch(function(){return null;});})).then(function(list){mergeOrders(list.filter(Boolean));});
}

/* RENDER PRODUCTS */
function prodCard(p){
  var b=document.createElement('button');b.className='prod';b.type='button';
  var dept=p.category==='Topi'?'ACCESSORIES':'TOPS';
  var favs=load('laras_merahprod_favs',[]);var isFav=favs.indexOf(String(p.id))>=0;
  var eff=effInfo(p);
  var was=eff?'<span class="was">'+rp(p.price)+'</span>':(p.originalPrice&&Number(p.originalPrice)>Number(p.price)?'<span class="was">'+rp(p.originalPrice)+'</span>':'');
  b.innerHTML='<div class="ph"><img src="'+esc(safeImg(p.img))+'" alt="'+esc(p.name)+'">'
    +(p.featured?'<span class="tag-org">Rawstate Original</span>':'')
    +(eff?'<span class="flash-badge">-'+eff.percent+'%</span>':'')
    +'<span class="fav'+(isFav?' on':'')+'"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg></span></div>'
    +'<div class="cat">'+esc(p.category)+' / '+dept+'</div>'
    +'<div class="nm">'+esc(p.name)+'</div>'
    +'<div class="pr"><span class="pnow">'+was+rp(eff?eff.price:p.price)+'</span><span class="addcart">+ Cart</span></div>'
    +'<div class="bdg">'+(eff?'<span class="flash-note">Flash Sale'+(eff.remaining!==null?' • sisa '+eff.remaining:'')+'</span>':'')+(hasZero(p)||totalStock(p)===0?'<span class="soldout">Stok Habis</span>':'')+'</div>';
  b.addEventListener('click',function(){openDetail(p.id)});
  var fv=b.querySelector('.fav');
  fv.addEventListener('click',function(e){
    e.stopPropagation();
    var f=load('laras_merahprod_favs',[]);var i=f.indexOf(String(p.id));
    if(i>=0){f.splice(i,1);fv.classList.remove('on')}else{f.push(String(p.id));fv.classList.add('on')}
    save('laras_merahprod_favs',f);
    renderFavCount();
    var fm=document.getElementById('favModal');if(fm&&fm.classList.contains('open'))renderFavGrid();
  });
  /* "+ Cart" is a real quick-add: it puts ONE piece in the cart with the
   * default variant (same first in-stock color/size the detail page would
   * preselect), then opens the cart drawer so the buyer sees exactly which
   * variant went in and can adjust or remove it there. */
  var ac=b.querySelector('.addcart');
  if(totalStock(p)===0){ac.textContent='Stok Habis';ac.style.textDecoration='none';ac.style.opacity='.55'}
  ac.addEventListener('click',function(e){
    e.stopPropagation();
    if(totalStock(p)===0){toast('Stok produk ini habis');return}
    var color=p.colors.find(function(c){return p.sizes.some(function(z){return (p.stock[c+'|'+z]||0)>0})})||p.colors[0];
    var size=p.sizes.find(function(z){return (p.stock[color+'|'+z]||0)>0})||p.sizes[0];
    var stock=p.stock[color+'|'+size]||0;
    var key=p.id+'|'+color+'|'+size;
    var ex=cart.find(function(i){return i.key===key});
    if(ex){if(ex.qty>=stock){toast('Stok varian ini sudah maksimal di keranjang');openDrawer();return}ex.qty+=1}
    else{cart.push({key:key,id:p.id,name:p.name,img:colorImg(p,color),price:effPrice(p),color:color,size:size,qty:1,weight:p.weight||500})}
    save(LS.cart,cart);renderCart();
    toast('Masuk keranjang: '+p.name+' ('+color+', Uk. '+size+')');
    openDrawer();
  });
  return b;
}
var sortMode='featured';
var SORT_LABELS={featured:'Featured',newest:'Newest','price-asc':'Price: Low to High','price-desc':'Price: High to Low'};
var flt={dept:[],cat:[],price:0,status:[]};
function deptOf(p){return (p.category==='Topi'||p.category==='Aksesoris')?'Accessories':(p.category==='Hoodie'||p.category==='Crewneck'||p.category==='Jaket')?'Outerwear':'Tops'}
function statusKeys(p){
  var ks=[];
  var ids=products.map(function(x){return Number(x.id)}).sort(function(a,b){return b-a}).slice(0,4);
  if(ids.indexOf(Number(p.id))>=0)ks.push('new');
  if(effInfo(p)||(p.originalPrice&&Number(p.originalPrice)>Number(p.price)))ks.push('sale');
  if(effInfo(p)||p.isFlashSale)ks.push('limited');
  return ks;
}
function applyFlt(p){
  if(flt.dept.length&&flt.dept.indexOf(deptOf(p))<0)return false;
  if(flt.cat.length&&flt.cat.indexOf(p.category)<0)return false;
  if(flt.price>0&&!(effPrice(p)<flt.price))return false;
  if(flt.status.length){var ks=statusKeys(p);if(!flt.status.some(function(s){return ks.indexOf(s)>=0}))return false}
  return true;
}
function filtersActive(){return flt.dept.length>0||flt.cat.length>0||flt.price>0||flt.status.length>0}
function renderProducts(){
  renderFlashBar();
  var f=document.getElementById('featuredGrid'),l=document.getElementById('latestGrid');if(!f||!l)return;f.innerHTML='';l.innerHTML='';
  var ls=document.getElementById('latestSec');
  var unified=sortMode!=='featured'||filtersActive();
  var vis;
  if(!unified){
    if(ls)ls.style.display='';
    products.filter(function(p){return p.featured}).slice(0,12).forEach(function(p){f.appendChild(prodCard(p))});
    products.filter(function(p){return !p.featured}).slice(0,8).forEach(function(p){l.appendChild(prodCard(p))});
    vis=products;
  }else{
    if(ls)ls.style.display='none';
    vis=products.filter(applyFlt);
    if(sortMode==='newest')vis.sort(function(a,b){return Number(b.id)-Number(a.id)});
    if(sortMode==='price-asc')vis.sort(function(a,b){return effPrice(a)-effPrice(b)});
    if(sortMode==='price-desc')vis.sort(function(a,b){return effPrice(b)-effPrice(a)});
    vis.forEach(function(p){f.appendChild(prodCard(p))});
    if(!vis.length)f.innerHTML='<div class="empty">Tidak ada produk yang cocok dengan filter ini.</div>';
  }
  var gc=document.getElementById('goodsCount');if(gc)gc.textContent=vis.length+' Goods Found';
  var ig=document.getElementById('instaGrid');ig.innerHTML='';
  products.slice(0,10).forEach(function(p){var im=document.createElement('img');im.src=p.img;im.alt='RAWSTATE — '+p.name;ig.appendChild(im)});
  renderFavCount();
  buildFilterOptions();
}
/* HEADER + HERO */
window.addEventListener('scroll',function(){document.getElementById('siteHeader').classList.toggle('scrolled',window.scrollY>40)},{passive:true});
(function(){var ft=document.querySelector('footer');if(!ft||!('IntersectionObserver' in window))return;var io=new IntersectionObserver(function(es){es.forEach(function(e){ft.classList.toggle('red',e.isIntersecting)})},{threshold:.12});io.observe(ft);})();
document.getElementById('burger').addEventListener('click',function(){document.getElementById('mobileMenu').classList.toggle('open')});
document.querySelectorAll('#mobileMenu a').forEach(function(a){a.addEventListener('click',function(){document.getElementById('mobileMenu').classList.remove('open')})});
var slides=document.querySelectorAll('.hero .slide'),dots=document.querySelectorAll('.hero-dots button'),curSlide=0,heroTimer=null;
document.querySelectorAll('.hero .slide img').forEach(function(im){var b=im.cloneNode();b.classList.add('bgfill');b.setAttribute('aria-hidden','true');b.alt='';im.parentNode.insertBefore(b,im)});
function goSlide(i){curSlide=(i+slides.length)%slides.length;slides.forEach(function(s,j){s.classList.toggle('active',j===curSlide)});dots.forEach(function(d,j){d.classList.toggle('on',j===curSlide)})}
function heroAuto(){clearInterval(heroTimer);heroTimer=setInterval(function(){goSlide(curSlide+1)},5000)}
document.getElementById('heroPrev').addEventListener('click',function(){goSlide(curSlide-1);heroAuto()});
document.getElementById('heroNext').addEventListener('click',function(){goSlide(curSlide+1);heroAuto()});
dots.forEach(function(d){d.addEventListener('click',function(){goSlide(Number(d.dataset.slide));heroAuto()})});
heroAuto();
/* DETAIL */
var dProd=null,dColor=null,dSize=null,dQty=1;
function openModal(id){document.getElementById(id).classList.add('open')}
function closeModal(id){document.getElementById(id).classList.remove('open')}
document.querySelectorAll('[data-close]').forEach(function(b){b.addEventListener('click',function(){closeModal(b.dataset.close)})});
/* Lightbox bukti bayar: gambar memenuhi lebar layar, bisa pinch-zoom,
   scroll, ketuk 2x untuk zoom 220%, klik latar / tombol Tutup / Esc menutup. */
function openProofLightbox(src,alt){
  var lb=document.getElementById('proofLightbox'),sc=document.getElementById('proofLightboxScroll'),im=document.getElementById('proofLightboxImg');
  if(!lb||!src)return;
  im.src=src;im.alt=alt||'Bukti pembayaran ukuran besar';
  sc.classList.remove('zoomed');sc.scrollTop=0;sc.scrollLeft=0;
  lb.classList.add('open');lb.setAttribute('aria-hidden','false');
  document.body.style.overflow='hidden';
  document.getElementById('proofLightboxClose').focus();
}
function closeProofLightbox(){
  var lb=document.getElementById('proofLightbox');if(!lb||!lb.classList.contains('open'))return;
  lb.classList.remove('open');lb.setAttribute('aria-hidden','true');
  document.getElementById('proofLightboxScroll').classList.remove('zoomed');
  document.body.style.overflow='';
}
document.addEventListener('click',function(e){
  var t=e.target;
  if(t&&t.closest){var im=t.closest('img.proof-thumb,img[data-proof-zoom]');if(im&&im.src){openProofLightbox(im.src,im.alt);return}}
  if(t&&(t.id==='proofLightbox'||t.id==='proofLightboxScroll'))closeProofLightbox();
});
document.getElementById('proofLightboxClose').addEventListener('click',closeProofLightbox);
document.getElementById('proofLightboxImg').addEventListener('dblclick',function(){
  document.getElementById('proofLightboxScroll').classList.toggle('zoomed');
});
document.addEventListener('keydown',function(e){if(e.key==='Escape')closeProofLightbox()});
/* FAVORITES */
function favIds(){return load('laras_merahprod_favs',[])}
function renderFavCount(){var n=favIds().length;document.querySelectorAll('[data-fav-count]').forEach(function(e){e.textContent=n;e.style.display=n?'':'none'})}
function renderFavGrid(){
  var g=document.getElementById('favGrid');if(!g)return;g.innerHTML='';
  var favs=favIds();
  var items=products.filter(function(p){return favs.indexOf(String(p.id))>=0});
  items.forEach(function(p){g.appendChild(prodCard(p))});
  var fe=document.getElementById('favEmpty');if(fe)fe.style.display=items.length?'none':'';
}
function openFavs(){renderFavGrid();openModal('favModal')}
['favBtn','favBtnM','favMenuLink'].forEach(function(id){var el=document.getElementById(id);if(el)el.addEventListener('click',function(e){e.preventDefault();openFavs()})});
/* SORT */
var sortBtn=document.getElementById('sortBtn'),sortPanel=document.getElementById('sortPanel');
if(sortBtn&&sortPanel){
  sortBtn.addEventListener('click',function(e){e.stopPropagation();sortPanel.classList.toggle('open')});
  document.addEventListener('click',function(e){if(!sortPanel.contains(e.target))sortPanel.classList.remove('open')});
  sortPanel.querySelectorAll('input[name="sortOpt"]').forEach(function(r){
    r.addEventListener('change',function(){
      sortMode=r.value;
      document.getElementById('sortLabel').textContent=SORT_LABELS[sortMode];
      sortPanel.classList.remove('open');
      renderProducts();
    });
  });
}
/* FILTER */
var fltSig='';
function buildFilterOptions(){
  var deptEl=document.getElementById('fltDept');if(!deptEl)return;
  var depts=['Tops','Outerwear','Accessories'];
  var cats=[];products.forEach(function(p){if(cats.indexOf(p.category)<0)cats.push(p.category)});
  var stats=[['new','New drop'],['sale','On sale'],['limited','Limited']];
  var sig=depts.map(function(d){return products.filter(function(p){return deptOf(p)===d}).length}).join(',')+'|'+cats.join(',')+'|'+stats.map(function(s){return products.filter(function(p){return statusKeys(p).indexOf(s[0])>=0}).length}).join(',');
  if(sig===fltSig)return;fltSig=sig;
  function rows(list,countFn,checkedList,attr){
    return list.map(function(it){
      var val=Array.isArray(it)?it[0]:it;var lab=Array.isArray(it)?it[1]:it;
      return '<label class="fd-row"><input type="checkbox" data-'+attr+'="'+esc(val)+'"'+(checkedList.indexOf(val)>=0?' checked':'')+'>'+esc(lab)+'<span class="fd-count">'+countFn(val)+'</span></label>';
    }).join('');
  }
  deptEl.innerHTML=rows(depts,function(d){return products.filter(function(p){return deptOf(p)===d}).length},flt.dept,'fdept');
  document.getElementById('fltCat').innerHTML=rows(cats,function(c){return products.filter(function(p){return p.category===c}).length},flt.cat,'fcat');
  document.getElementById('fltStatus').innerHTML=rows(stats,function(s){return products.filter(function(p){return statusKeys(p).indexOf(s)>=0}).length},flt.status,'fstatus');
}
var filterDrawer=document.getElementById('filterDrawer'),filterOverlay=document.getElementById('filterOverlay');
function openFilter(){if(filterDrawer)filterDrawer.classList.add('open');if(filterOverlay)filterOverlay.classList.add('open')}
function closeFilter(){if(filterDrawer)filterDrawer.classList.remove('open');if(filterOverlay)filterOverlay.classList.remove('open')}
var filterBtn=document.getElementById('filterBtn');if(filterBtn)filterBtn.addEventListener('click',openFilter);
var filterClose=document.getElementById('filterClose');if(filterClose)filterClose.addEventListener('click',closeFilter);
if(filterOverlay)filterOverlay.addEventListener('click',closeFilter);
if(filterDrawer){
  filterDrawer.addEventListener('change',function(e){
    var t=e.target;
    function sync(attr,list){var v=t.getAttribute(attr);if(!v)return;var i=list.indexOf(v);if(t.checked&&i<0)list.push(v);if(!t.checked&&i>=0)list.splice(i,1)}
    if(t.hasAttribute('data-fdept'))sync('data-fdept',flt.dept);
    else if(t.hasAttribute('data-fcat'))sync('data-fcat',flt.cat);
    else if(t.hasAttribute('data-fstatus'))sync('data-fstatus',flt.status);
    else if(t.name==='fltPrice')flt.price=Number(t.value)||0;
    renderProducts();
  });
}
var filterReset=document.getElementById('filterReset');
if(filterReset)filterReset.addEventListener('click',function(){
  flt={dept:[],cat:[],price:0,status:[]};fltSig='';
  var pr=document.querySelector('input[name="fltPrice"][value="0"]');if(pr)pr.checked=true;
  buildFilterOptions();renderProducts();
});
function stockOf(){if(!dProd||!dColor||!dSize)return 0;return dProd.stock[dColor+'|'+dSize]||0}
var dPhoto=null;
function detailPhotos(){var list=[colorImg(dProd,dColor)];(dProd.gallery||[]).forEach(function(g){if(g&&list.indexOf(g)<0)list.push(g)});return list}
/* Panduan ukuran standar toko (cm, diukur datar): [lebar dada, panjang badan].
   Angka standar — minta ubah kapan saja kalau ukuran aslinya beda. */
var SIZE_CHART={S:[52,68],M:[54,70],L:[56,72],XL:[58,74]};
function sizeChartHtml(p){
  if(!p||!p.sizes||(p.sizes.length===1&&p.sizes[0]==='All Size'))return '';
  var rows=p.sizes.filter(function(z){return SIZE_CHART[z]}).map(function(z){
    return '<tr><td>'+z+'</td><td>'+SIZE_CHART[z][0]+'</td><td>'+SIZE_CHART[z][1]+'</td></tr>';
  }).join('');
  if(!rows)return '';
  return '<div class="size-chart"><h4>PANDUAN UKURAN</h4><table><tr><th>Ukuran</th><th>Lebar Dada</th><th>Panjang</th></tr>'+rows+'</table><div class="note">Satuan cm, diukur datar.</div></div>';
}
function renderDetail(){
  var photos=detailPhotos();if(!dPhoto||photos.indexOf(dPhoto)<0)dPhoto=photos[0];
  var dIm=document.getElementById('dImg');var target=dPhoto;
  if(dIm.getAttribute('src')!==target){dIm.style.opacity='0';var pre=new Image();pre.onload=function(){dIm.src=target;dIm.style.opacity='1'};pre.onerror=function(){dIm.src=target;dIm.style.opacity='1'};pre.src=target}
  dIm.alt=dProd.name+' — warna '+dColor;
  var th=document.getElementById('dThumbs');th.innerHTML='';
  if(photos.length>1){photos.forEach(function(u,i){var tb=document.createElement('button');tb.type='button';tb.className='d-thumb'+(u===dPhoto?' sel':'');tb.setAttribute('aria-label','Foto produk '+(i+1));tb.innerHTML='<img src="'+esc(safeImg(u))+'" alt="">';tb.addEventListener('click',function(){dPhoto=u;renderDetail()});th.appendChild(tb)});}
  document.getElementById('dName').textContent=dProd.name;
  var dEff=effInfo(dProd);
  document.getElementById('dPrice').innerHTML=dEff
    ?'<span class="d-was">'+rp(dProd.price)+'</span>'+rp(dEff.price)+'<span class="d-pct">-'+dEff.percent+'%</span>'
      +'<div class="flash-note" style="margin-top:4px">Flash Sale berakhir dalam <span data-flash-count="'+dEff.endsAt+'">'+fmtFlashCount(dEff.endsAt-nowSrv())+'</span>'+(dEff.remaining!==null?' • sisa kuota '+dEff.remaining:'')+'</div>'
    :rp(dProd.price);
  var cw=document.getElementById('dColors');cw.innerHTML='';
  dProd.colors.forEach(function(c){var b=document.createElement('button');b.className='chip'+(c===dColor?' sel':'');b.textContent=c;b.addEventListener('click',function(){dColor=c;if((dProd.stock[dColor+'|'+dSize]||0)===0){var f=dProd.sizes.find(function(z){return (dProd.stock[dColor+'|'+z]||0)>0});if(f)dSize=f}renderDetail()});cw.appendChild(b)});
  var sw=document.getElementById('dSizes');sw.innerHTML='';
  dProd.sizes.forEach(function(z){var st=dProd.stock[dColor+'|'+z]||0;var b=document.createElement('button');b.className='chip'+(z===dSize?' sel':'');b.textContent=z;b.disabled=st===0;if(st===0)b.textContent=z+' — Stok Habis';b.addEventListener('click',function(){dSize=z;dQty=1;renderDetail()});sw.appendChild(b)});
  document.getElementById('dQty').textContent=dQty;
  var dSt=document.getElementById('dStock');dSt.textContent=stockOf()===0?'Stok Habis':'';dSt.style.display=stockOf()===0?'':'none';
  var dD=document.getElementById('dDesc');dD.textContent=dProd.description||'';dD.style.display=dProd.description?'':'none';
  var dC=document.getElementById('dChart');dC.innerHTML=sizeChartHtml(dProd);dC.style.display=dC.innerHTML?'':'none';
  document.getElementById('dAdd').disabled=stockOf()===0;
  document.getElementById('dAdd').textContent=stockOf()===0?'Stok Habis':'Masukkan Keranjang';
}
function openDetail(id){closeModal('favModal');dProd=prodById(id);if(!dProd)return;dColor=dProd.colors.find(function(c){return dProd.sizes.some(function(z){return (dProd.stock[c+'|'+z]||0)>0})})||dProd.colors[0];dSize=dProd.sizes.find(function(z){return (dProd.stock[dColor+'|'+z]||0)>0})||dProd.sizes[0];dQty=1;dPhoto=null;renderDetail();openModal('detailModal')}
document.getElementById('dMinus').addEventListener('click',function(){if(dQty>1){dQty--;renderDetail()}});
document.getElementById('dPlus').addEventListener('click',function(){if(dQty<stockOf()){dQty++;renderDetail()}});
document.getElementById('dAdd').addEventListener('click',function(){
  if(stockOf()===0)return;
  var key=dProd.id+'|'+dColor+'|'+dSize;var ex=cart.find(function(i){return i.key===key});
  if(ex){ex.qty=Math.min(stockOf(),ex.qty+dQty)}else{cart.push({key:key,id:dProd.id,name:dProd.name,img:colorImg(dProd,dColor),price:effPrice(dProd),color:dColor,size:dSize,qty:dQty,weight:dProd.weight||500})}
  save(LS.cart,cart);renderCart();closeModal('detailModal');toast('Masuk keranjang: '+dProd.name);openDrawer();
});
/* CART */
function cartCount(){return cart.reduce(function(a,i){return a+i.qty},0)}
function syncCartPrices(){var ch=false;cart.forEach(function(it){var p=prodById(it.id);if(p){var ep=effPrice(p);if(it.price!==ep){it.price=ep;ch=true}}});if(ch)save(LS.cart,cart)}
function subtotal(){syncCartPrices();return cart.reduce(function(a,i){return a+i.price*i.qty},0)}
function renderCart(){
  document.querySelectorAll('[data-cart-count]').forEach(function(e){e.textContent=cartCount()});
  var w=document.getElementById('cartItems');w.innerHTML='';
  if(!cart.length){w.innerHTML='<div class="empty">Keranjang masih kosong.<br>Lihat koleksi RAWSTATE dan pilih favoritmu.</div>'}
  cart.forEach(function(it,idx){
    var row=document.createElement('div');row.className='cart-item';
    var p=prodById(it.id);
    var variantHtml;
    if(p&&p.colors&&p.sizes){
      var colOpts=p.colors.map(function(c){return '<option value="'+esc(c)+'"'+(c===it.color?' selected':'')+'>'+esc(c)+'</option>'}).join('');
      var sizeOpts=p.sizes.map(function(z){var st=p.stock[it.color+'|'+z]||0;return '<option value="'+esc(z)+'"'+(z===it.size?' selected':'')+(st===0?' disabled':'')+'>'+esc(z)+(st===0?' — Habis':'')+'</option>'}).join('');
      variantHtml='<div class="v-edit"><label>Warna <select class="ci-color" aria-label="Warna">'+colOpts+'</select></label><label>Ukuran <select class="ci-size" aria-label="Ukuran">'+sizeOpts+'</select></label></div><div class="v">'+rp(it.price)+' / pcs</div>';
    }else{
      variantHtml='<div class="v">'+esc(it.color)+' • Ukuran '+esc(it.size)+' • '+rp(it.price)+'</div>';
    }
    row.innerHTML='<img src="'+esc(safeImg(it.img))+'" alt="'+esc(it.name)+'"><div class="ci-mid"><div class="n">'+esc(it.name)+'</div>'+variantHtml+'<div class="qty-row"><span class="qty"><button data-a="min" aria-label="Kurangi">−</button><span>'+it.qty+'</span><button data-a="plus" aria-label="Tambah">+</button></span><button class="remove-btn">Hapus</button></div></div><div class="ci-price">'+rp(it.price*it.qty)+'</div>';
    var cs=row.querySelector('.ci-color'),ss=row.querySelector('.ci-size');
    function applyVariant(){
      if(!p)return;
      var nc=cs?cs.value:it.color,ns=ss?ss.value:it.size;
      if(nc===it.color&&ns===it.size)return;
      var st=p.stock[nc+'|'+ns]||0;
      if(st===0){toast('Varian itu stoknya habis');renderCart();renderSummary();return}
      var nkey=it.id+'|'+nc+'|'+ns;
      var other=cart.find(function(x){return x!==it&&x.key===nkey});
      it.color=nc;it.size=ns;it.key=nkey;it.img=colorImg(p,nc);
      if(it.qty>st)it.qty=st;
      if(other){other.qty=Math.min(st,other.qty+it.qty);cart.splice(cart.indexOf(it),1)}
      save(LS.cart,cart);renderCart();renderSummary();
      toast('Varian diganti: '+nc+', Uk. '+ns);
    }
    if(cs)cs.addEventListener('change',function(){
      var nc=cs.value;
      var keep=(p.stock[nc+'|'+it.size]||0)>0?it.size:null;
      var valid=keep||p.sizes.find(function(z){return (p.stock[nc+'|'+z]||0)>0});
      if(ss&&valid)ss.value=valid;
      applyVariant();
    });
    if(ss)ss.addEventListener('change',applyVariant);
    row.querySelector('[data-a="min"]').addEventListener('click',function(){if(it.qty>1)it.qty--;else cart.splice(idx,1);save(LS.cart,cart);renderCart();renderSummary()});
    row.querySelector('[data-a="plus"]').addEventListener('click',function(){var p=prodById(it.id);var st=p?(p.stock[it.color+'|'+it.size]||0):99;if(it.qty<st)it.qty++;else toast('Jumlah maksimal untuk varian ini sudah tercapai');save(LS.cart,cart);renderCart();renderSummary()});
    row.querySelector('.remove-btn').addEventListener('click',function(){cart.splice(idx,1);save(LS.cart,cart);renderCart();renderSummary()});
    w.appendChild(row);
  });
  document.getElementById('subTotal').textContent=rp(subtotal());
}
function openDrawer(){document.getElementById('drawer').classList.add('open');document.getElementById('overlay').classList.add('open')}
function closeDrawer(){document.getElementById('drawer').classList.remove('open');document.getElementById('overlay').classList.remove('open')}
document.getElementById('cartBtn').addEventListener('click',openDrawer);
document.getElementById('cartBtnM').addEventListener('click',openDrawer);
document.getElementById('drawerClose').addEventListener('click',closeDrawer);
document.getElementById('overlay').addEventListener('click',closeDrawer);
document.getElementById('continueBtn').addEventListener('click',closeDrawer);
function showView(v){
  ['cartView','checkoutView'].forEach(function(x){document.getElementById(x).classList.toggle('hidden',x!==v)});
  document.getElementById('footCart').classList.toggle('hidden',v!=='cartView');
  document.getElementById('footCheckout').classList.toggle('hidden',v!=='checkoutView');
}
document.getElementById('toCheckout').addEventListener('click',function(){
  if(!cart.length){toast('Keranjang masih kosong');return}
  if(me){
    var fn=document.getElementById('fName'),fp=document.getElementById('fPhone'),fe=document.getElementById('fEmail');
    if(fn&&!fn.value)fn.value=me.name||'';if(fp&&!fp.value)fp.value=me.phone||'';if(fe&&!fe.value)fe.value=me.email||'';
    if(me.province&&provSel&&!provSel.value){provSel.value=me.province;fillCities();if(me.city){citySel.value=me.city;fillDists();if(me.district)distSel.value=me.district}var fa=document.getElementById('fAddr');if(fa&&!fa.value)fa.value=me.address||'';var fpo=document.getElementById('fPostal');if(fpo&&!fpo.value)fpo.value=me.postal||''}
  }
  showView('checkoutView');renderSummary();
});
document.getElementById('backCart').addEventListener('click',function(){showView('cartView')});
/* WILAYAH */
var WILAYAH={};
if(typeof PROVINCES!=='undefined'){PROVINCES.forEach(function(p){var o={};p.c.forEach(function(c){o[c[0]]=c[1]});WILAYAH[p.n]=o})}
var provSel=document.getElementById('fProv'),citySel=document.getElementById('fCity'),distSel=document.getElementById('fDist');
Object.keys(WILAYAH).forEach(function(p){var o=document.createElement('option');o.value=p;o.textContent=p;provSel.appendChild(o)});
function fillCities(){citySel.innerHTML='<option value="">— Pilih Kota/Kabupaten —</option>';distSel.innerHTML='<option value="">— Pilih Kecamatan —</option>';var c=WILAYAH[provSel.value]||{};Object.keys(c).forEach(function(k){var o=document.createElement('option');o.value=k;o.textContent=k;citySel.appendChild(o)})}
function fillDists(){distSel.innerHTML='<option value="">— Pilih Kecamatan —</option>';var arr=((WILAYAH[provSel.value]||{})[citySel.value])||[];arr.forEach(function(k){var o=document.createElement('option');o.value=k;o.textContent=k;distSel.appendChild(o)})}
provSel.addEventListener('change',function(){fillCities();renderSummary()});
citySel.addEventListener('change',function(){fillDists();renderSummary()});
distSel.addEventListener('change',renderSummary);
/* SHIPPING — tarif & zona dari pengaturan server (shipCfg), rumus yang sama
   dengan perhitungan ulang di server saat pesanan dibuat. */
function zoneKeyOf(prov){if(typeof PROVINCES==='undefined')return null;for(var i=0;i<PROVINCES.length;i++)if(PROVINCES[i].n===prov)return PROVINCES[i].z;return null}
function totalWeight(){return cart.reduce(function(a,i){return a+(i.weight||500)*i.qty},0)}
function shipCost(){
  if(!cart.length)return 0;
  if(shipCfg.freeThreshold>0&&subtotal()>=shipCfg.freeThreshold)return 0;
  var courier=document.getElementById('fCourier').value;if(!courier||!provSel.value)return 0;
  var z=zoneKeyOf(provSel.value);if(!z)return 0;
  var kg=Math.max(1,Math.ceil(totalWeight()/1000));var rate=(shipCfg.rates[courier]||{})[z]||0;return rate*kg;
}
function fillCouriers(){var s=document.getElementById('fCourier');var cur=s.value;s.innerHTML='';COURIERS.forEach(function(c){var o=document.createElement('option');o.value=c[0];o.textContent=c[1];s.appendChild(o)});if(cur&&COURIER_LABEL[cur])s.value=cur}
fillCouriers();
document.getElementById('fCourier').addEventListener('change',renderSummary);
document.getElementById('fPay').addEventListener('change',renderSummary);
function renderSummary(){
  var box=document.getElementById('summaryBox');if(!box)return;
  var ship=shipCost();var free=shipCfg.freeThreshold>0&&subtotal()>=shipCfg.freeThreshold&&cart.length>0;
  var z=provSel.value?zoneKeyOf(provSel.value):null;
  var originCity=(shipCfg.originCity||'Bandung').split(',')[0];
  box.innerHTML=cart.map(function(i){return esc(i.name)+' ('+esc(i.color)+', '+esc(i.size)+') x'+i.qty+' — '+rp(i.price*i.qty)}).join('<br>')+
  '<br>Subtotal: '+rp(subtotal())+
  '<br>Ongkir'+(provSel.value?' (Zona '+(ZONE_LABELS[z]||z||'-')+', dari '+esc(originCity)+')':' (pilih provinsi dulu)')+': '+(free?'<span class="free-note">GRATIS</span>':rp(ship))+
  '<div class="tot">Total Bayar: '+rp(subtotal()+ship)+'</div>';
  var pay=document.getElementById('fPay').value;
  var payKey=PAY_KEYS[pay]||'transfer';
  var instr=payCfg[payKey]||'';
  document.getElementById('payInstr').innerHTML=instr?'<div class="pay-instr"><strong>Instruksi '+esc(pay)+':</strong><br>'+esc(instr)+'</div>':'';
}
/* GPS */
document.getElementById('gpsBtn').addEventListener('click',function(){
  var st=document.getElementById('gpsStatus');
  if(!navigator.geolocation){st.textContent='Perangkat ini tidak mendukung GPS.';return}
  st.textContent='Mengambil lokasi... izinkan akses lokasi bila diminta.';
  navigator.geolocation.getCurrentPosition(function(pos){
    var lat=pos.coords.latitude,lon=pos.coords.longitude;
    fetch('https://nominatim.openstreetmap.org/reverse?format=json&lat='+lat+'&lon='+lon+'&zoom=18&addressdetails=1',{headers:{'Accept':'application/json'}})
    .then(function(r){return r.json()}).then(function(d){
      var a=d.address||{};var addr=d.display_name||'';
      document.getElementById('fAddr').value=addr;
      st.textContent='Lokasi ditemukan: '+addr;
      var provName=a.state||'';var cityName=a.city||a.town||a.county||a.state_district||'';
      Object.keys(WILAYAH).forEach(function(p){if(provName.toLowerCase().indexOf(p.toLowerCase().replace('di ',''))>=0||p.toLowerCase().indexOf(provName.toLowerCase())>=0){provSel.value=p;fillCities()}});
      if(citySel.options.length>1){for(var i=0;i<citySel.options.length;i++){if(cityName && citySel.options[i].value.toLowerCase().indexOf(cityName.toLowerCase().replace('kota ','').replace('kabupaten ',''))>=0){citySel.value=citySel.options[i].value;fillDists();break}}}
      renderSummary();
    }).catch(function(){st.textContent='Koordinat didapat ('+lat.toFixed(5)+', '+lon.toFixed(5)+'), tetapi alamat gagal dimuat. Isi alamat secara manual.'});
  },function(err){st.textContent='GPS gagal: '+err.message+'. Isi alamat secara manual.'},{enableHighAccuracy:true,timeout:15000});
});
/* ORDER + WHATSAPP */
function buildOrder(){
  var pay=document.getElementById('fPay').value;
  var courierKey=document.getElementById('fCourier').value;
  return {id:'—',number:'—',ts:Date.now(),status:'Baru',statusKey:'baru',payStatus:'Belum Bayar',payStatusKey:'belum_bayar',proof:null,rejected:false,resi:'',name:document.getElementById('fName').value.trim(),phone:document.getElementById('fPhone').value.trim(),prov:provSel.value,city:citySel.value,dist:distSel.value,addr:document.getElementById('fAddr').value.trim(),courier:COURIER_LABEL[courierKey]||courierKey,pay:pay,items:cart.map(function(i){return {productId:i.id,name:i.name,color:i.color,size:i.size,qty:i.qty,price:i.price,img:i.img}}),subtotal:subtotal(),ship:shipCost(),total:subtotal()+shipCost()};
}
function orderText(o){
  var lines=['PESANAN — RAWSTATE','No. Pesanan: '+(o.number||o.id||'-'),''];
  o.items.forEach(function(i){lines.push('• '+i.name+' ('+i.color+', Uk. '+i.size+') x'+i.qty+' — '+rp(i.price*i.qty))});
  lines.push('','Subtotal: '+rp(o.subtotal),'Ongkir ('+o.courier+'): '+(o.ship===0?'GRATIS':rp(o.ship)),'TOTAL: '+rp(o.total),'','Nama: '+o.name,'HP: '+o.phone,'Alamat: '+o.addr+', Kec. '+o.dist+', '+o.city+', '+o.prov,'Pembayaran: '+o.pay,'Status Pembayaran: '+(o.payStatus||'-'),'Status Pesanan: '+(o.status||'Baru'));
  if(o.resi)lines.push('Kurir: '+o.courier+' • No. Resi: '+o.resi);
  return lines.join('\n');
}
function currentOrderForSend(){return lastOrder||buildOrder()}
document.getElementById('placeOrder').addEventListener('click',function(){
  var btn=this;
  if(!cart.length){toast('Keranjang masih kosong');return}
  var name=document.getElementById('fName').value.trim(),phone=document.getElementById('fPhone').value.trim();
  var email=document.getElementById('fEmail').value.trim(),postal=document.getElementById('fPostal').value.trim();
  var prov=provSel.value,city=citySel.value,dist=distSel.value,addr=document.getElementById('fAddr').value.trim();
  var courierKey=document.getElementById('fCourier').value;
  var payKey=PAY_KEYS[document.getElementById('fPay').value]||'transfer';
  if(!name||!phone||!prov||!city||!dist||!addr){toast('Lengkapi nama, HP, provinsi, kota, kecamatan, dan alamat dulu');return}
  if(!courierKey){toast('Pilih kurir dulu ya');return}
  var items=cart.map(function(i){return {productId:i.id,size:i.size,color:i.color,qty:i.qty}});
  btn.disabled=true;
  api('orders/create',{body:{name:name,phone:phone,email:email,province:prov,city:city,district:dist,address:addr,postal:postal,paymentMethod:payKey,courier:courierKey,items:items}}).then(function(j){
    btn.disabled=false;
    if(j.products)setSrvProducts(j.products);
    setFlash(j);
  if(j.journals)srvJournals=j.journals;
    var o=upsertOrder(j.order);rememberRef(o.number,phone);lastOrder=o;
    cart=[];save(LS.cart,cart);renderCart();renderProducts();showView('cartView');closeDrawer();
    openPayPage(o.number);
    toast('Pesanan '+o.number+' dibuat. Selesaikan pembayaran.');
  }).catch(function(e){btn.disabled=false;toast(e.message);});
});
function sendWAOrder(o){if(!o||!o.items.length){toast('Tidak ada rincian pesanan');return}var w=window.open('https://wa.me/'+ADMIN_WA+'?text='+encodeURIComponent(orderText(o)),'_blank');if(!w){copyText(orderText(o),'Popup diblokir — rincian pesanan sudah disalin, tempel manual ke WhatsApp admin')}}
function sendWA(){sendWAOrder(currentOrderForSend())}
function copyText(txt,msg){if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(txt).then(function(){toast(msg)},function(){fallbackCopy(txt,msg)})}else fallbackCopy(txt,msg)}
function copyOrder(){copyText(orderText(currentOrderForSend()),'Rincian pesanan tersalin')}
function fallbackCopy(txt,msg){var ta=document.createElement('textarea');ta.value=txt;document.body.appendChild(ta);ta.select();try{document.execCommand('copy');toast(msg||'Tersalin')}catch(e){toast('Gagal menyalin — salin manual dari ringkasan')}document.body.removeChild(ta)}
document.getElementById('waBtn').addEventListener('click',sendWA);
document.getElementById('copyBtn').addEventListener('click',copyOrder);
/* BATAS WAKTU PEMBAYARAN — countdown dari createdAt + payCfg.deadlineHours */
function payDeadlineParts(){var pc=payCfg||{};function p(v,mx){var n=Number(v);return isFinite(n)?Math.min(mx,Math.max(0,Math.round(n))):0}return {h:p(pc.deadlineHours,168),m:p(pc.deadlineMinutes,59),s:p(pc.deadlineSeconds,59)}}
function payDeadlineMs(){var p=payDeadlineParts();var t=p.h*3600+p.m*60+p.s;return (t>=1?t:24*3600)*1000}
function payDeadlineTs(o){return (o.ts||0)+payDeadlineMs()}
function isPayable(o){return o.payStatusKey==='belum_bayar'&&o.statusKey!=='batal'}
function fmtCountdown(ms){
  if(ms<0)ms=0;
  var s=Math.floor(ms/1000),h=Math.floor(s/3600),m=Math.floor((s%3600)/60),ss=s%60;
  function p2(n){return (n<10?'0':'')+n}
  return p2(h)+':'+p2(m)+':'+p2(ss);
}
function fmtDeadlineWIB(ts){
  try{return new Date(ts).toLocaleString('id-ID',{timeZone:'Asia/Jakarta',day:'numeric',month:'long',year:'numeric',hour:'2-digit',minute:'2-digit'})+' WIB'}catch(e){return new Date(ts).toLocaleString('id-ID')}
}
function countdownHTML(o){
  var dl=payDeadlineTs(o);
  return '<div style="margin-top:10px;font-size:13px;color:#8a3324"><strong>Sisa waktu bayar: <span data-countdown="'+dl+'">'+fmtCountdown(dl-Date.now())+'</span></strong><br>Batas akhir pembayaran: '+esc(fmtDeadlineWIB(dl))+'</div>';
}
function tickCountdowns(){
  document.querySelectorAll('[data-countdown]').forEach(function(el){
    el.textContent=fmtCountdown(Number(el.getAttribute('data-countdown'))-Date.now());
  });
}
setInterval(tickCountdowns,1000);
/* PEMBAYARAN */
function payChip(o){
  var cls={'Belum Bayar':'unpaid','Menunggu Verifikasi':'waiting','Lunas':'paid','Bayar di Tempat':'cod'}[o.payStatus]||'unpaid';
  return '<span class="chip-status '+cls+'">'+esc(o.payStatus)+'</span>';
}
function payDetailHTML(o){
  var dest=payCfg[o.payKey]||'';
  return '<div class="pay-detail"><strong>'+esc(o.pay)+'</strong><br>Tujuan pembayaran:<br><span class="acc">'+esc(dest)+'</span><br>Jumlah yang harus dibayar persis: <strong>'+rp(o.total)+'</strong></div>';
}
var payOrderId=null,pendingProof=null,pendingProofMeta=null;
function openPayPage(id){if(!orderById(id))return;payOrderId=id;pendingProof=null;pendingProofMeta=null;renderPayPage();openModal('payModal')}
function renderPayPage(){
  var o=orderById(payOrderId);if(!o)return;
  document.getElementById('payTitle').textContent='Pembayaran '+o.number;
  var h='<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap"><strong style="font-size:13px;letter-spacing:.1em">STATUS PEMBAYARAN</strong>'+payChip(o)+'</div>';
  h+='<div class="summary-box" style="margin-top:12px"><pre style="white-space:pre-wrap;font-family:inherit;margin:0">'+esc(orderText(o))+'</pre></div>';
  if(o.statusKey==='batal'){
    h+='<div class="pay-instr" style="color:#b00"><strong>Pesanan ini dibatalkan'+(o.cancelReason?' — '+esc(o.cancelReason):'')+'.</strong><br>Tidak perlu membayar pesanan ini. Silakan buat pesanan baru bila masih ingin membeli.</div>';
  }else{
  h+=payDetailHTML(o);
  if(isPayable(o))h+=countdownHTML(o);
  if(o.payStatusKey!=='bayar_di_tempat'){
    if(o.payStatus==='Lunas'){
      h+='<div class="pay-instr">Pembayaran sudah terverifikasi admin. Terima kasih — pesananmu sedang kami siapkan.</div>';
      if(o.proof)h+='<img class="proof-thumb" src="'+esc(safeImg(o.proof))+'" alt="Bukti bayar yang sudah dikirim" title="Ketuk untuk memperbesar"><div class="proof-zoom-hint">Ketuk gambar untuk melihat ukuran besar</div>';
    }else if(o.payStatus==='Menunggu Verifikasi'){
      h+='<div class="pay-instr">Bukti bayar kamu sudah terkirim dan sedang menunggu verifikasi admin. Status akan berubah menjadi Lunas setelah diverifikasi.</div>';
      if(o.proof)h+='<img class="proof-thumb" src="'+esc(safeImg(o.proof))+'" alt="Bukti bayar yang sudah dikirim" title="Ketuk untuk memperbesar"><div class="proof-zoom-hint">Ketuk gambar untuk melihat ukuran besar</div>';
    }else{
      if(o.rejected)h+='<p style="color:#b00;font-weight:700;font-size:14px;margin:14px 0 0">Bukti bayar sebelumnya ditolak admin. Silakan upload ulang bukti yang benar.</p>';
      h+='<div class="upload-box"><div style="font-weight:800;font-size:12px;letter-spacing:.14em">UPLOAD BUKTI BAYAR (FOTO / SCREENSHOT JPG ATAU PNG)</div><input type="file" id="proofFile" accept="image/*" style="margin-top:12px;width:100%"><img id="proofPreview" class="hidden" data-proof-zoom alt="Pratinjau bukti bayar" title="Ketuk untuk memperbesar" style="cursor:zoom-in"><button class="btn-black" id="proofSend" style="width:100%" disabled>Kirim Bukti Bayar</button></div>';
    }
  }else{
    h+='<div class="pay-instr">Pesanan lama (bayar di tempat): pantau proses pesananmu di menu Pesanan Saya.</div>';
  }
  }
  h+='<div id="buyerPushBox"></div>';
  h+='<div class="pay-actions"><button class="btn-black" id="payWA">Kirim ke WhatsApp Admin</button><button class="btn-outline" id="payMyOrders" style="border-color:var(--brown);color:var(--brown)">Lihat Pesanan Saya</button></div>';
  document.getElementById('payBody').innerHTML=h;
  if(window.renderBuyerPushBox)window.renderBuyerPushBox(o);
  document.getElementById('payWA').addEventListener('click',function(){sendWAOrder(o)});
  document.getElementById('payMyOrders').addEventListener('click',function(){closeModal('payModal');renderMyOrders();openModal('ordersModal')});
  var pf=document.getElementById('proofFile');
  if(pf){
    pf.addEventListener('change',function(){
      var file=pf.files&&pf.files[0];if(!file)return;
      var rd=new FileReader();
      rd.onload=function(){
        var img=new Image();
        img.onload=function(){
          /* aHash 8x8 buat deteksi bukti yang sama/mirip dipakai ulang. */
          var ah='';try{var ac=document.createElement('canvas');ac.width=8;ac.height=8;var ax=ac.getContext('2d');ax.drawImage(img,0,0,8,8);var px=ax.getImageData(0,0,8,8).data,gs=[],sum=0;for(var i=0;i<64;i++){var g=0.299*px[i*4]+0.587*px[i*4+1]+0.114*px[i*4+2];gs.push(g);sum+=g}var avg=sum/64,bits='';for(var j=0;j<64;j++)bits+=gs[j]>=avg?'1':'0';for(var k=0;k<64;k+=4)ah+=parseInt(bits.slice(k,k+4),2).toString(16);}catch(e){}
          pendingProofMeta={aHash:ah,name:file.name||'',size:file.size||0,type:file.type||'',width:img.width,height:img.height};
          /* File asli dikirim apa adanya bila <=1,5MB supaya metadata
             (EXIF/software) tetap terbaca pemeriksa keaslian di server.
             Lebih besar dari itu baru dikompres via canvas. */
          if(rd.result.length<=2100000){pendingProof=rd.result;}
          else{var max=900,sc=Math.min(1,max/Math.max(img.width,img.height));var cv=document.createElement('canvas');cv.width=Math.max(1,Math.round(img.width*sc));cv.height=Math.max(1,Math.round(img.height*sc));cv.getContext('2d').drawImage(img,0,0,cv.width,cv.height);pendingProof=cv.toDataURL('image/jpeg',0.82);}
          var pv=document.getElementById('proofPreview');pv.src=pendingProof;pv.classList.remove('hidden');
          document.getElementById('proofSend').disabled=false;
        };
        img.onerror=function(){toast('File gambar tidak bisa dibaca. Coba file lain.')};
        img.src=rd.result;
      };
      rd.readAsDataURL(file);
    });
    document.getElementById('proofSend').addEventListener('click',function(){
      if(!pendingProof){toast('Pilih foto bukti bayar dulu');return}
      var btn=this;btn.disabled=true;
      api('orders/proof',{body:{orderId:o._id,phone:o.phone,proof:pendingProof,proofMeta:pendingProofMeta}}).then(function(j){
        pendingProof=null;pendingProofMeta=null;upsertOrder(j.order);renderPayPage();toast('Bukti bayar terkirim — menunggu verifikasi admin');
      }).catch(function(e){btn.disabled=false;toast(e.message);});
    });
  }
}
/* PESANAN SAYA + LACAK + RATING */
function starsStr(v){var f=Math.round(v),s='';for(var i=1;i<=5;i++)s+=i<=f?'★':'☆';return s}
function ratingHTML(o){
  if(o.statusKey!=='selesai')return '';
  var h='';
  o.items.forEach(function(it){
    var r=ratings.find(function(x){return x.orderId===o._id&&x.productId===it.productId});
    if(r){h+='<div class="rate-box"><div style="font-size:13px"><strong>'+esc(it.name)+'</strong></div><div style="color:var(--accent);font-size:15px">'+starsStr(r.stars)+'</div>'+(r.comment?'<div style="font-size:13px;color:#555">'+esc(r.comment)+'</div>':'')+'<div style="font-size:12px;color:#137333">Rating terkirim — terima kasih!</div></div>'}
    else{h+='<div class="rate-box"><div style="font-size:13px"><strong>'+esc(it.name)+'</strong></div><div class="starb" data-starb="'+o._id+'|'+it.productId+'">'+[1,2,3,4,5].map(function(n){return '<button type="button" data-n="'+n+'" aria-label="'+n+' bintang">★</button>'}).join('')+'</div><input type="text" data-rate-comment="'+o._id+'|'+it.productId+'" placeholder="Tulis ulasanmu (opsional)"><button class="btn-black" data-rate-send="'+o._id+'|'+it.productId+'" style="width:100%">Kirim Rating</button></div>'}
  });
  return h?'<div style="margin-top:6px"><div style="font-weight:800;font-size:12px;letter-spacing:.12em;margin-top:10px">KASIH RATING</div>'+h+'</div>':'';
}
function orderCardEl(o){
  var card=document.createElement('div');card.className='order-card';
  var steps=['Baru','Diproses','Dikirim','Selesai'];
  var si=steps.indexOf(o.status);if(si<0)si=0;
  var tl=o.statusKey==='batal'?'<p style="color:#b00;font-weight:700;font-size:13px;margin:10px 0 0">Dibatalkan'+(o.cancelReason?' — '+esc(o.cancelReason):'')+'</p>':'<div class="timeline">'+steps.map(function(s,i){var c=i<si?'done':(i===si?(o.status==='Selesai'?'done':'now'):'');return '<div class="tl-step '+c+'">'+s+'</div>'}).join('')+'</div>';
  var items=o.items.map(function(i){return '<div class="oc-item">'+(i.img?'<img src="'+esc(safeImg(i.img))+'" alt="'+esc(i.name)+'">':'')+'<div><div class="n">'+esc(i.name)+'</div><div class="v">'+esc(i.color)+' • Uk. '+esc(i.size)+' • x'+i.qty+' — '+rp(i.price*i.qty)+'</div></div></div>'}).join('');
  var h='<div class="oc-head"><span class="oc-id">'+esc(o.number)+'</span>'+payChip(o)+'</div><div class="oc-date">'+new Date(o.ts).toLocaleString('id-ID')+'</div>'+items+tl;
  h+='<div style="font-size:12px;color:#666">Status pesanan: <strong>'+esc(o.status)+'</strong> • Kurir: '+esc(o.courier)+' • Pembayaran: '+esc(o.pay)+'</div>';
  if((o.status==='Dikirim'||o.status==='Selesai')&&o.resi)h+='<div class="resi-box">No. Resi ('+esc(o.courier)+'): <strong>'+esc(o.resi)+'</strong><button class="copy-btn" data-copy-resi="'+esc(o.resi)+'">Salin Resi</button></div>';
  h+='<div class="oc-total"><span>Total Bayar</span><span>'+rp(o.total)+'</span></div>';
  if(isPayable(o))h+=countdownHTML(o);
  if(o.payStatus==='Belum Bayar'&&o.statusKey!=='batal')h+='<button class="btn-black" data-pay-now="'+esc(o.number)+'" style="width:100%;margin-top:10px">Bayar Sekarang</button>';
  h+=ratingHTML(o);
  card.innerHTML=h;
  card.querySelectorAll('[data-pay-now]').forEach(function(b){b.addEventListener('click',function(){closeModal('ordersModal');openPayPage(b.dataset.payNow)})});
  card.querySelectorAll('[data-copy-resi]').forEach(function(b){b.addEventListener('click',function(){copyText(b.dataset.copyResi,'Nomor resi tersalin')})});
  card.querySelectorAll('[data-starb]').forEach(function(box){
    box.querySelectorAll('button').forEach(function(b){b.addEventListener('click',function(){
      box.dataset.value=b.dataset.n;
      box.querySelectorAll('button').forEach(function(x){x.classList.toggle('on',Number(x.dataset.n)<=Number(b.dataset.n))});
    })});
  });
  card.querySelectorAll('[data-rate-send]').forEach(function(b){b.addEventListener('click',function(){
    var parts=b.dataset.rateSend.split('|');var oid=Number(parts[0]),pid=Number(parts[1]);
    var box=card.querySelector('[data-starb="'+oid+'|'+pid+'"]');var n=box?Number(box.dataset.value||0):0;
    if(!n){toast('Pilih bintangnya dulu ya');return}
    var cInp=card.querySelector('[data-rate-comment="'+oid+'|'+pid+'"]');
    api('orders/rate',{body:{orderId:oid,productId:pid,stars:n,comment:cInp?cInp.value.trim():'',phone:o.phone}}).then(function(j){
      if(j.ratings)ratings=j.ratings;toast('Rating terkirim. Makasih!');
      if(document.getElementById('ordersModal').classList.contains('open'))paintMyOrders();
    }).catch(function(e){toast(e.message);});
  })});
  return card;
}
function paintMyOrders(){
  var w=document.getElementById('ordersBody');
  if(!orders.length){
    w.innerHTML='<div class="empty">Belum ada pesanan.<br>'+(token?'Pesanan yang kamu buat sambil masuk — atau dengan nomor HP yang sama dengan akunmu — muncul di sini.':'Masuk ke akunmu, atau buat pesanan dari perangkat ini — pesananmu muncul di sini. Bisa juga lacak satu pesanan lewat formulir Lacak Pesanan di atas.')+'</div><button class="btn-black" id="ordersShop" style="width:100%">Kembali Belanja</button>';
    document.getElementById('ordersShop').addEventListener('click',function(){closeModal('ordersModal');document.getElementById('toko').scrollIntoView({behavior:'smooth'})});
    return;
  }
  w.innerHTML='';
  orders.forEach(function(o){w.appendChild(orderCardEl(o))});
}
function renderMyOrders(){
  var w=document.getElementById('ordersBody');
  w.innerHTML='<div class="empty">Memuat pesanan dari server…</div>';
  refreshMyOrders().then(function(){paintMyOrders();});
}
document.querySelectorAll('.orders-link').forEach(function(a){a.addEventListener('click',function(e){e.preventDefault();renderMyOrders();openModal('ordersModal')})});
document.querySelectorAll('.track-link').forEach(function(a){a.addEventListener('click',function(e){e.preventDefault();renderMyOrders();openModal('ordersModal');var t=document.getElementById('trackNo');if(t)t.focus()})});
document.getElementById('trackBtn').addEventListener('click',function(){
  var no=document.getElementById('trackNo').value.trim(),ph=document.getElementById('trackPhone').value;
  var box=document.getElementById('trackResult');
  if(!no||!ph){box.innerHTML='<div class="err">Isi nomor pesanan dan nomor HP saat checkout dulu ya.</div>';return}
  box.innerHTML='<div class="empty">Mencari pesanan…</div>';
  api('orders/track',{body:{number:no,phone:ph}}).then(function(j){
    if(!j.found){box.innerHTML='<div class="err">Pesanan tidak ditemukan. Cek lagi nomor pesanan dan nomor HP saat checkout ya.</div>';return}
    var o=upsertOrder(j.order);rememberRef(o.number,ph);
    box.innerHTML='';box.appendChild(orderCardEl(o));
    paintMyOrders();
  }).catch(function(e){box.innerHTML='<div class="err">'+esc(e.message)+'</div>';});
});
/* INFO MODAL */
var INFO={'Cara Order':'Pilih produk, tentukan warna dan ukuran, lalu masukkan ke keranjang. Buka keranjang, isi data penerima dan alamat lengkap, pilih kurir dan metode pembayaran, lalu tekan Buat Pesanan. Kamu akan diarahkan ke halaman pembayaran: bayar sesuai total yang tertera, lalu upload foto/screenshot bukti bayar di halaman itu. Pantau proses pesananmu kapan saja lewat menu Pesanan Saya.','FAQ':'<strong>Pengiriman dari mana?</strong> Bandung.<br><strong>Berapa lama pengiriman?</strong> Umumnya 2–5 hari kerja tergantung zona.<br><strong>Di mana saya melihat status pesanan?</strong> Di menu Pesanan Saya — ada status pembayaran dan perjalanan pesanan dari Baru sampai Selesai, termasuk nomor resi.<br><strong>Bisa tukar ukuran?</strong> Bisa, lihat Kebijakan Pengembalian.<br><strong>Gratis ongkir?</strong> Ya, untuk belanja Rp 300.000 ke atas.','Kebijakan Pengembalian':'Pengembalian diterima maksimal 7 hari setelah barang diterima, dengan syarat tag masih terpasang dan barang belum dicuci/dipakai. Hubungi admin via WhatsApp dengan menyertakan nomor pesanan dan alasan penukaran. Ongkir pengembalian ditanggung pembeli, kecuali kesalahan dari pihak RAWSTATE.','Konfirmasi Pembayaran':'Cara tercepat: upload foto/screenshot bukti bayar langsung di halaman pembayaran setelah checkout — status pembayaranmu berubah menjadi Menunggu Verifikasi, lalu Lunas setelah admin memeriksa. Kamu juga bisa mengirim bukti ke WhatsApp admin 0858-6392-9641 beserta nomor pesanan. Konfirmasi diproses pada jam kerja, pesanan dikirim di hari yang sama bila konfirmasi masuk sebelum pukul 16.00 WIB.'};
document.querySelectorAll('[data-info]').forEach(function(a){a.addEventListener('click',function(e){e.preventDefault();document.getElementById('infoTitle').textContent=a.dataset.info;document.getElementById('infoBody').innerHTML=INFO[a.dataset.info]||'';openModal('infoModal')})});
/* ============ AKUN PEMBELI (server: OTP email via Resend) ============ */
var EYE='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
var EYE_OFF='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 4l16 16"/><path d="M9.9 5.9A10.8 10.8 0 0 1 12 5.5c6.5 0 10 6.5 10 6.5a17 17 0 0 1-3.2 3.7M6 8A16 16 0 0 0 2 12s3.5 6.5 10 6.5c1.2 0 2.3-.2 3.3-.6"/></svg>';
function pwFieldHTML(id,label,ph){
  return '<div class="field"><label for="'+id+'">'+esc(label)+'</label><div class="eye-wrap"><input id="'+id+'" type="password" placeholder="'+esc(ph||'')+'" autocomplete="off"><button class="eye-btn" type="button" data-eye="'+id+'" aria-label="Tampilkan / sembunyikan">'+EYE+'</button></div></div>';
}
function wireEyes(root){
  (root||document).querySelectorAll('[data-eye]').forEach(function(btn){
    if(btn.dataset.wired)return;btn.dataset.wired='1';btn.innerHTML=EYE;
    btn.addEventListener('click',function(){
      var inp=document.getElementById(btn.dataset.eye);if(!inp)return;
      var show=inp.type==='password';inp.type=show?'text':'password';btn.innerHTML=show?EYE_OFF:EYE;
    });
  });
}
function fillWilayahSelects(provSelEl,citySelEl,distSelEl,provName,cityName,distName){
  provSelEl.innerHTML='<option value="">— Pilih Provinsi —</option>';
  Object.keys(WILAYAH).forEach(function(p){var o=document.createElement('option');o.value=p;o.textContent=p;provSelEl.appendChild(o)});
  function fillC(){citySelEl.innerHTML='<option value="">— Pilih Kota/Kabupaten —</option>';distSelEl.innerHTML='<option value="">— Pilih Kecamatan —</option>';var c=WILAYAH[provSelEl.value]||{};Object.keys(c).forEach(function(k){var o=document.createElement('option');o.value=k;o.textContent=k;citySelEl.appendChild(o)});if(cityName){citySelEl.value=cityName;fillD()}}
  function fillD(){distSelEl.innerHTML='<option value="">— Pilih Kecamatan —</option>';var arr=((WILAYAH[provSelEl.value]||{})[citySelEl.value])||[];arr.forEach(function(k){var o=document.createElement('option');o.value=k;o.textContent=k;distSelEl.appendChild(o)});if(distName)distSelEl.value=distName}
  provSelEl.addEventListener('change',fillC);citySelEl.addEventListener('change',fillD);
  if(provName){provSelEl.value=provName;fillC()}
}
function openAccount(){renderAccount();openModal('accountModal')}
document.querySelectorAll('.account-link').forEach(function(a){a.addEventListener('click',function(e){e.preventDefault();openAccount()})});
function accTab(mode){
  var m=document.getElementById('accTabMasuk'),d=document.getElementById('accTabDaftar');
  var bm=document.getElementById('accBtnMasuk'),bd=document.getElementById('accBtnDaftar');
  if(!m||!d||!bm||!bd)return;
  m.classList.toggle('hidden',mode==='daftar');d.classList.toggle('hidden',mode!=='daftar');
  bm.classList.toggle('on',mode!=='daftar');bd.classList.toggle('on',mode==='daftar');
  var e=document.getElementById('accErr');if(e)e.innerHTML='';
}
function renderAccount(){
  var box=document.getElementById('accountBody');
  document.getElementById('accountTitle').textContent=me?('Halo, '+me.name):'Akun Saya';
  if(me){renderProfile(box);return}
  box.innerHTML='<div id="accErr"></div>'
  +'<div class="acc-tabs"><button type="button" id="accBtnMasuk" class="on">Masuk</button><button type="button" id="accBtnDaftar">Daftar</button></div>'
  +'<div id="accTabMasuk">'
  +'<div class="field"><label for="liEmail">Email</label><input id="liEmail" type="email" placeholder="email@contoh.com" autocomplete="email"></div>'
  +pwFieldHTML('liPass','Password','Password kamu')
  +'<button class="btn-black" id="liGo" style="width:100%">Masuk</button>'
  +'<p style="margin-top:10px"><button type="button" class="linklike" id="fgLink">Lupa Password?</button></p></div>'
  +'<div id="accTabDaftar" class="hidden">'
  +'<div class="field"><label for="rgName">Nama Lengkap</label><input id="rgName" placeholder="Nama kamu" autocomplete="name"></div>'
  +'<div class="field"><label for="rgPhone">Nomor HP / WhatsApp</label><input id="rgPhone" type="tel" placeholder="08xxxxxxxxxx" autocomplete="tel"></div>'
  +'<div class="field"><label for="rgEmail">Email</label><input id="rgEmail" type="email" placeholder="email@contoh.com" autocomplete="email"></div>'
  +pwFieldHTML('rgPass','Password','Minimal 6 karakter')
  +'<button class="btn-black" id="rgGo" style="width:100%">Daftar & Kirim Kode Verifikasi</button>'
  +'<div id="otpZone"></div></div>';
  wireEyes(box);
  document.getElementById('accBtnMasuk').addEventListener('click',function(){accTab('masuk')});
  document.getElementById('accBtnDaftar').addEventListener('click',function(){accTab('daftar')});
  document.getElementById('liGo').addEventListener('click',doLogin);
  document.getElementById('fgLink').addEventListener('click',renderForgot);
  document.getElementById('rgGo').addEventListener('click',startRegister);
}
function accErr(msg){var e=document.getElementById('accErr');if(e)e.innerHTML='<div class="err">'+esc(msg)+'</div>'}
function doLogin(){
  var email=document.getElementById('liEmail').value.trim().toLowerCase(),pass=document.getElementById('liPass').value;
  api('auth/login',{body:{email:email,password:pass}}).then(function(j){
    token=1; me=j.buyer;
    refreshMyOrders();renderAccount();
    toast('Berhasil masuk. Halo, '+(me.name||'').split(' ')[0]+'!');
  }).catch(function(e){accErr(e.message);});
}
function doLogout(){
  api('auth/logout',{body:{}}).catch(function(){});
  token=null; me=null;orders=[];
  renderAccount();toast('Sampai jumpa!');
}
function startRegister(){
  var name=document.getElementById('rgName').value.trim(),phone=document.getElementById('rgPhone').value.trim(),email=document.getElementById('rgEmail').value.trim().toLowerCase(),pass=document.getElementById('rgPass').value;
  if(!name||!phone||!email||pass.length<6){toast('Isi nama, HP, email, dan password minimal 6 karakter ya.');return}
  pendingReg={name:name,phone:phone,email:email};
  api('auth/register/start',{body:{name:name,phone:phone,email:email,password:pass}}).then(function(){
    lastOtpSentAt=Date.now();
    document.getElementById('otpZone').innerHTML='<div class="okmsg">Kode verifikasi sudah dikirim ke email kamu — cek inbox/spam.</div>'
    +'<div class="field"><label for="otpInput">Kode Verifikasi (6 digit)</label><input id="otpInput" inputmode="numeric" maxlength="6" placeholder="••••••"></div>'
    +'<button class="btn-black" id="otpGo" style="width:100%">Verifikasi & Buat Akun</button>'
    +'<p style="margin-top:8px"><button type="button" class="linklike" id="otpResend">Kirim Ulang Kode</button></p>';
    document.getElementById('otpGo').addEventListener('click',verifyRegister);
    document.getElementById('otpResend').addEventListener('click',resendOtp);
    toast('Kode verifikasi dikirim ke email kamu.');
  }).catch(function(e){toast(e.message);});
}
function resendOtp(){
  if(!pendingReg){toast('Belum ada kode yang diminta.');return}
  if(Date.now()-lastOtpSentAt<60000){toast('Tunggu 60 detik sebelum kirim ulang ya.');return}
  var passEl=document.getElementById('rgPass');var pass=passEl?passEl.value:'';
  if(!pass){toast('Isi lagi password di form daftar buat kirim ulang kode ya.');return}
  api('auth/register/start',{body:{name:pendingReg.name,phone:pendingReg.phone,email:pendingReg.email,password:pass}}).then(function(){
    lastOtpSentAt=Date.now();toast('Kode verifikasi baru dikirim ke email kamu.');
  }).catch(function(e){toast(e.message);});
}
function verifyRegister(){
  if(!pendingReg){toast('Belum ada kode yang diminta.');return}
  var v=document.getElementById('otpInput').value.trim();
  api('auth/register/verify',{body:{email:pendingReg.email,code:v}}).then(function(j){
    token=1; me=j.buyer;pendingReg=null;
    refreshMyOrders();renderAccount();
    toast('Akun berhasil dibuat. Selamat datang, '+(me.name||'').split(' ')[0]+'!');
  }).catch(function(e){toast(e.message);});
}
function renderForgot(){
  var box=document.getElementById('accountBody');
  document.getElementById('accountTitle').textContent='Lupa Password';
  box.innerHTML='<p style="font-size:13px;color:#555;line-height:1.7;margin-top:0">Masukkan email akunmu — kode verifikasi akan dikirim ke email kamu untuk mengatur ulang kata sandi.</p><div id="fgErr"></div>'
  +'<div class="field"><label for="fgEmail">Email</label><input id="fgEmail" type="email" placeholder="email@contoh.com"></div>'
  +'<button class="btn-black" id="fgGo" style="width:100%">Kirim Kode Verifikasi</button><div id="fgOtp"></div>'
  +'<p style="margin-top:12px"><button type="button" class="linklike" id="fgBack">← Kembali Masuk</button></p>';
  document.getElementById('fgBack').addEventListener('click',function(){document.getElementById('accountTitle').textContent='Akun Saya';renderAccount()});
  document.getElementById('fgGo').addEventListener('click',startForgot);
}
function startForgot(){
  var email=document.getElementById('fgEmail').value.trim().toLowerCase();
  api('auth/forgot/start',{body:{email:email}}).then(function(){
    pendingForgot={email:email};
    document.getElementById('fgErr').innerHTML='';
    document.getElementById('fgOtp').innerHTML='<div class="okmsg">Kode verifikasi sudah dikirim ke email kamu — cek inbox/spam.</div>'
    +'<div class="field"><label for="fgOtpInput">Kode Verifikasi</label><input id="fgOtpInput" inputmode="numeric" maxlength="6"></div>'
    +pwFieldHTML('fgNew','Password Baru','Minimal 6 karakter')+pwFieldHTML('fgNew2','Konfirmasi Password Baru','Ulangi password baru')
    +'<button class="btn-black" id="fgVerify" style="width:100%">Atur Password Baru</button>';
    wireEyes(document.getElementById('fgOtp'));
    document.getElementById('fgVerify').addEventListener('click',verifyForgot);
  }).catch(function(e){document.getElementById('fgErr').innerHTML='<div class="err">'+esc(e.message)+'</div>';});
}
function verifyForgot(){
  if(!pendingForgot){toast('Belum ada kode yang diminta.');return}
  var n1=document.getElementById('fgNew').value,n2=document.getElementById('fgNew2').value;
  if(n1.length<6){toast('Password minimal 6 karakter.');return}
  if(n1!==n2){toast('Konfirmasi password tidak sama.');return}
  var v=document.getElementById('fgOtpInput').value.trim();
  api('auth/forgot/verify',{body:{email:pendingForgot.email,code:v,newPassword:n1}}).then(function(){
    pendingForgot=null;toast('Password berhasil diganti — silakan masuk.');
    document.getElementById('accountTitle').textContent='Akun Saya';renderAccount();
  }).catch(function(e){toast(e.message);});
}
function renderProfile(box){
  var b=me;if(!b)return;
  box.innerHTML='<p style="font-size:13px;color:#555;margin-top:0">'+esc(b.email)+' · '+esc(b.phone)+'</p>'
  +'<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn-black" id="pfOrders" style="flex:1 1 160px">Pesanan Saya</button><button class="btn-outline" id="pfLogout" style="border-color:var(--brown);color:var(--brown);flex:1 1 120px">Keluar</button></div>'
  +'<h3 style="color:#3E2F23;font-size:13px;letter-spacing:.12em;margin:20px 0 10px">Profil & Alamat Default</h3><div id="pfMsg"></div>'
  +'<div class="field"><label for="pfName">Nama</label><input id="pfName" value="'+esc(b.name)+'"></div>'
  +'<div class="field"><label for="pfPhone">Nomor HP</label><input id="pfPhone" value="'+esc(b.phone)+'"></div>'
  +'<div class="field"><label>Provinsi</label><select id="pfProv"></select></div>'
  +'<div class="field"><label>Kota / Kabupaten</label><select id="pfCity"></select></div>'
  +'<div class="field"><label>Kecamatan</label><select id="pfDist"></select></div>'
  +'<div class="field"><label>Detail Alamat</label><textarea id="pfAddr" placeholder="Jl. Contoh No. 12, RT/RW, patokan">'+esc(b.address||'')+'</textarea></div>'
  +'<div class="field"><label for="pfPostal">Kode Pos</label><input id="pfPostal" inputmode="numeric" value="'+esc(b.postal||'')+'"></div>'
  +'<button class="gps-btn" id="pfGpsBtn" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3.2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/><circle cx="12" cy="12" r="8"/></svg> Gunakan Lokasi Saya</button>'
  +'<p class="gps-status" id="pfGpsStatus"></p>'
  +'<button class="btn-black" id="pfSave" style="width:100%">Simpan Profil</button>'
  +'<h3 style="color:#3E2F23;font-size:13px;letter-spacing:.12em;margin:20px 0 10px">Ganti Password</h3>'
  +pwFieldHTML('cpOld','Password Lama','Password saat ini')+pwFieldHTML('cpNew','Password Baru','Minimal 6 karakter')+pwFieldHTML('cpNew2','Konfirmasi Password Baru','Ulangi password baru')
  +'<button class="btn-black" id="cpGo" style="width:100%">Ganti Password</button>';
  wireEyes(box);
  fillWilayahSelects(document.getElementById('pfProv'),document.getElementById('pfCity'),document.getElementById('pfDist'),b.province||'',b.city||'',b.district||'');
  document.getElementById('pfGpsBtn').addEventListener('click',function(){
    var st=document.getElementById('pfGpsStatus');
    if(!navigator.geolocation){st.textContent='Perangkat ini tidak mendukung GPS.';return}
    st.textContent='Mengambil lokasi... izinkan akses lokasi bila diminta.';
    navigator.geolocation.getCurrentPosition(function(pos){
      var lat=pos.coords.latitude,lon=pos.coords.longitude;
      fetch('https://nominatim.openstreetmap.org/reverse?format=json&lat='+lat+'&lon='+lon+'&zoom=18&addressdetails=1',{headers:{'Accept':'application/json'}})
      .then(function(r){return r.json()}).then(function(d){
        var a=d.address||{};var addr=d.display_name||'';
        document.getElementById('pfAddr').value=addr;
        var provName=(a.state||'').toLowerCase(),mp='';
        Object.keys(WILAYAH).forEach(function(p){if(!mp&&(provName.indexOf(p.toLowerCase().replace('di ',''))>=0||p.toLowerCase().indexOf(provName)>=0))mp=p});
        var mc='',md='';
        if(mp){
          var cityName=(a.city||a.town||a.county||a.state_district||'').toLowerCase().replace('kota ','').replace('kabupaten ','');
          Object.keys(WILAYAH[mp]||{}).forEach(function(k){if(!mc&&(k.toLowerCase().indexOf(cityName)>=0||cityName.indexOf(k.toLowerCase().replace('kota ','').replace('kab. ',''))>=0))mc=k});
          if(mc){
            var cands=[a.suburb,a.city_district,a.village,a.neighbourhood,a.town];
            var arr=(WILAYAH[mp]||{})[mc]||[];
            for(var ci=0;ci<cands.length&&!md;ci++){if(!cands[ci])continue;var cn=String(cands[ci]).toLowerCase();for(var di=0;di<arr.length;di++){if(arr[di].toLowerCase().indexOf(cn)>=0||cn.indexOf(arr[di].toLowerCase())>=0){md=arr[di];break}}}
          }
        }
        fillWilayahSelects(document.getElementById('pfProv'),document.getElementById('pfCity'),document.getElementById('pfDist'),mp,mc,md);
        st.textContent='Lokasi ditemukan: '+addr;
      }).catch(function(){st.textContent='Koordinat didapat ('+lat.toFixed(5)+', '+lon.toFixed(5)+'), tetapi alamat gagal dimuat. Isi alamat secara manual.'});
    },function(err){st.textContent='GPS gagal: '+err.message+'. Isi alamat secara manual.'},{enableHighAccuracy:true,timeout:15000});
  });
  document.getElementById('pfOrders').addEventListener('click',function(){closeModal('accountModal');renderMyOrders();openModal('ordersModal')});
  document.getElementById('pfLogout').addEventListener('click',doLogout);
  document.getElementById('pfSave').addEventListener('click',saveProfile);
  document.getElementById('cpGo').addEventListener('click',changePassword);
}
function saveProfile(){
  if(!me)return;
  api('auth/profile/update',{body:{name:document.getElementById('pfName').value.trim(),phone:document.getElementById('pfPhone').value.trim(),province:document.getElementById('pfProv').value,city:document.getElementById('pfCity').value,district:document.getElementById('pfDist').value,address:document.getElementById('pfAddr').value.trim(),postal:document.getElementById('pfPostal').value.trim()}}).then(function(j){
    me=j.buyer||me;document.getElementById('accountTitle').textContent='Halo, '+me.name;
    document.getElementById('pfMsg').innerHTML='<div class="okmsg">Profil tersimpan.</div>';
  }).catch(function(e){toast(e.message);});
}
function changePassword(){
  if(!me)return;
  var old=document.getElementById('cpOld').value,n1=document.getElementById('cpNew').value,n2=document.getElementById('cpNew2').value;
  if(n1.length<6){toast('Password baru minimal 6 karakter.');return}
  if(n1!==n2){toast('Konfirmasi password baru tidak sama.');return}
  api('auth/password/change',{body:{oldPassword:old,newPassword:n1}}).then(function(){
    toast('Password berhasil diganti.');
    document.getElementById('cpOld').value='';document.getElementById('cpNew').value='';document.getElementById('cpNew2').value='';
  }).catch(function(e){toast(e.message);});
}
/* ADMIN — PIN diperiksa server (header x-admin-pin), tidak disimpan di client */
var taps=0,tapTimer=null;
document.getElementById('wordmark').addEventListener('click',function(){taps++;clearTimeout(tapTimer);tapTimer=setTimeout(function(){taps=0},1600);if(taps>=5){taps=0;showAdminPage()}});
var flTaps=0,flTapTimer=null;
document.getElementById('footLogo').addEventListener('click',function(){
  flTaps++;
  if(flTapTimer)clearTimeout(flTapTimer);
  flTapTimer=setTimeout(function(){flTaps=0},2500);
  if(flTaps>=5){flTaps=0;showAdminPage()}
});
var pinEye=document.getElementById('pinEye');pinEye.innerHTML=EYE;
pinEye.addEventListener('click',function(){var inp=document.getElementById('pinInput');var show=inp.type==='password';inp.type=show?'text':'password';pinEye.innerHTML=show?EYE_OFF:EYE});
/* ============ HALAMAN ADMIN (#admin) ============
 * Panel admin adalah halaman penuh dengan alamat sendiri (#admin), bukan
 * modal ngambang: refresh tetap di halaman ini, tombol Kembali browser
 * balik ke toko. Sesi pemilik diingat 30 hari via cookie server +
 * localStorage, jadi refresh tidak pernah minta PIN ulang selama sesi
 * masih hidup. */
var adminPageOpen=false;
function showAdminPage(){
  if(adminPageOpen){enterAdmin();return}
  adminPageOpen=true;
  document.getElementById('adminPage').classList.add('open');
  document.body.style.overflow='hidden';
  if(location.hash!=='#admin')history.pushState(null,'','#admin');
  enterAdmin();
}
function hideAdminPage(fromHash){
  if(!adminPageOpen)return;
  adminPageOpen=false;
  document.getElementById('adminPage').classList.remove('open');
  document.body.style.overflow='';
  if(!fromHash&&location.hash==='#admin')history.back();
}
function enterAdmin(){
  if(adminAuthed){unlockAdminView();reloadAdmin().catch(function(){});return}
  lockAdminView();
  tryRestoreSession(1).then(function(ok){if(ok)unlockAdminView();});
}
function unlockAdminView(){
  document.getElementById('adminLocked').classList.add('hidden');
  document.getElementById('adminUnlocked').classList.remove('hidden');
  document.getElementById('adminLogoutBtn').classList.remove('hidden');
  renderAdmin();
}
function lockAdminView(){
  document.getElementById('adminUnlocked').classList.add('hidden');
  document.getElementById('adminLocked').classList.remove('hidden');
  document.getElementById('adminLogoutBtn').classList.add('hidden');
  refreshPinModal();
}
window.addEventListener('hashchange',function(){
  if(location.hash==='#admin')showAdminPage();
  else hideAdminPage(true);
});
document.getElementById('adminBackBtn').addEventListener('click',function(){hideAdminPage(false)});
function refreshPinModal(){
  if(adminAuthed){unlockAdminView();return}
  document.getElementById('pinFormWrap').classList.remove('hidden');
  document.getElementById('pinForgotWrap').classList.add('hidden');
  document.getElementById('pinLabel').textContent='PIN Pemilik';
  document.getElementById('pinGo').textContent='Masuk Panel Admin';
  document.getElementById('pinNote').textContent='Sekali masuk, perangkat ini diingat 30 hari — refresh atau buka lagi halaman admin langsung masuk tanpa PIN. Pakai tombol Keluar di panel untuk mengakhiri sesi perangkat ini.';
  document.getElementById('pinErr').textContent='';
  document.getElementById('pinInput').value='';
}
document.getElementById('pinGo').addEventListener('click',function(){
  var val=document.getElementById('pinInput').value;
  if(!val){document.getElementById('pinErr').textContent='Isi PIN dulu ya.';return}
  api('admin/state',{adminPin:val}).then(function(j){
    adminPin=val;adminAuthed=true;
    /* Ingat perangkat ini 30 hari: tukar PIN dengan token sesi server. */
    api('admin/session',{adminPin:val,method:'POST'}).catch(function(){});
    applyAdminState(j);
    document.getElementById('pinErr').textContent='';unlockAdminView();
    toast('Selamat datang di Panel Admin.');
  }).catch(function(e){document.getElementById('pinErr').textContent=e.message;});
});
document.getElementById('pinForgotLink').addEventListener('click',function(e){
  e.preventDefault();
  document.getElementById('pinFormWrap').classList.add('hidden');
  document.getElementById('pinForgotWrap').classList.remove('hidden');
  document.getElementById('admForgotErr').innerHTML='';document.getElementById('admForgotStep').innerHTML='';
});
document.getElementById('pinBackLink').addEventListener('click',function(e){e.preventDefault();refreshPinModal()});
document.getElementById('admForgotStartBtn').addEventListener('click',function(){
  var em=document.getElementById('admForgotEmail').value.trim();
  var err=document.getElementById('admForgotErr');
  if(!em){err.innerHTML='<div class="err">Isi email pemilik dulu ya.</div>';return}
  err.innerHTML='';
  api('admin/forgot/start',{body:{email:em}}).then(function(){
    document.getElementById('admForgotStep').innerHTML='<div class="okmsg">Kode sudah dikirim ke '+esc(em)+' — cek inbox/spam.</div>'
    +'<div class="field"><label for="admForgotCode">Kode Verifikasi</label><input id="admForgotCode" inputmode="numeric" placeholder="6 digit dari email"></div>'
    +pwFieldHTML('admForgotPin','PIN Baru','Minimal 6 karakter')
    +'<button class="btn-black" id="admForgotVerifyBtn" style="width:100%">Atur PIN Baru</button>';
    wireEyes(document.getElementById('admForgotStep'));
    document.getElementById('admForgotVerifyBtn').addEventListener('click',function(){
      var code=document.getElementById('admForgotCode').value.trim();
      var np=document.getElementById('admForgotPin').value;
      if(np.length<6){toast('PIN baru minimal 6 karakter.');return}
      api('admin/forgot/verify',{body:{email:em,code:code,newPin:np}}).then(function(){
        toast('PIN admin berhasil diatur ulang. Masuk pakai PIN baru ya.');
        refreshPinModal();
      }).catch(function(e){toast(e.message);});
    });
  }).catch(function(e){err.innerHTML='<div class="err">'+esc(e.message)+'</div>';});
});
function applyAdminState(j){
  setFlash(j);
  if(j.products)setSrvProducts(j.products);
  adminOrders=(j.orders||[]).map(mapOrder);
  if(j.shipCfg)shipCfg=j.shipCfg;
  if(j.payCfg)payCfg=j.payCfg;
  adminEmail=j.adminEmail||adminEmail;
  renderProducts();fillCouriers();renderSummary();
}
function reloadAdmin(){
  return api('admin/state',{adminPin:adminPin}).then(function(j){applyAdminState(j);renderAdmin();});
}
document.querySelectorAll('.admin-tabs button').forEach(function(b){b.addEventListener('click',function(){
  document.querySelectorAll('.admin-tabs button').forEach(function(x){x.classList.remove('on')});b.classList.add('on');
  ['products','orders','flash','journals','settings'].forEach(function(t){document.getElementById('tab-'+t).classList.toggle('hidden',t!==b.dataset.tab)});
  // Always refetch from the server on a tab switch so a panel left open
  // never shows a stale order list (new orders arrive while it sits open).
  reloadAdmin().catch(function(e){toast(e.message)});
})});
function adminOrderAction(o,act,btn){
  var card=btn.closest('.order-item');var resiInp=card?card.querySelector('[data-resi]'):null;var r=resiInp?resiInp.value.trim():'';
  function done(msg){reloadAdmin().then(function(){toast(msg)}).catch(function(e){toast(e.message)})}
  if(act==='verify'){api('admin/verify-payment',{adminPin:adminPin,body:{orderId:o._id,ok:true}}).then(function(){done('Pembayaran '+o.number+' terverifikasi — Lunas')}).catch(function(e){toast(e.message)});}
  if(act==='reject'){api('admin/verify-payment',{adminPin:adminPin,body:{orderId:o._id,ok:false}}).then(function(){done('Bukti '+o.number+' ditolak — pembeli bisa upload ulang')}).catch(function(e){toast(e.message)});}
  if(act==='process'){api('admin/order-status',{adminPin:adminPin,body:{orderId:o._id,status:'diproses',resi:r}}).then(function(){done('Pesanan '+o.number+' → Diproses')}).catch(function(e){toast(e.message)});}
  if(act==='ship'){if(!r&&!o.resi){toast('Isi nomor resi dulu — wajib untuk menandai pesanan Dikirim');return}api('admin/order-status',{adminPin:adminPin,body:{orderId:o._id,status:'dikirim',resi:r||o.resi}}).then(function(){done('Pesanan '+o.number+' → Dikirim')}).catch(function(e){toast(e.message)});}
  if(act==='done'){api('admin/order-status',{adminPin:adminPin,body:{orderId:o._id,status:'selesai',resi:r}}).then(function(){done('Pesanan '+o.number+' → Selesai')}).catch(function(e){toast(e.message)});}
  if(act==='cancel'){api('admin/order-status',{adminPin:adminPin,body:{orderId:o._id,status:'batal',resi:r}}).then(function(){done('Pesanan '+o.number+' dibatalkan')}).catch(function(e){toast(e.message)});}
}
function fmtTanggal(ts){
  var d=new Date(ts);
  return d.toLocaleDateString('id-ID',{weekday:'long',day:'numeric',month:'long',year:'numeric'})+' • '+d.toLocaleTimeString('id-ID',{hour:'2-digit',minute:'2-digit'})+' WIB';
}
var orderFilter=null; // status tab terpilih di Pesanan Masuk
var ORDER_TABS=[
  {key:'baru',label:'Baru'},
  {key:'diproses',label:'Diproses'},
  {key:'dikirim',label:'Dikirim'},
  {key:'selesai',label:'Selesai'},
  {key:'batal',label:'Batal'}
];
function renderAdminOrders(to){
  to.innerHTML='';
  if(!adminOrders.length){to.innerHTML='<p style="font-size:14px;color:#666">Belum ada pesanan masuk.</p>';return}
  // Five swipeable status tabs (Baru/Diproses/Dikirim/Selesai/Batal); a tap
  // shows only that section. Orders awaiting payment verification stay in
  // "Baru" but sort first there and add a red badge on the tab.
  var counts={baru:0,diproses:0,dikirim:0,selesai:0,batal:0};
  var verifCount=0;
  adminOrders.forEach(function(o){
    if(counts[o.statusKey]!==undefined)counts[o.statusKey]++;
    if(o.payStatus==='Menunggu Verifikasi'&&o.statusKey!=='batal')verifCount++;
  });
  if(!orderFilter){
    orderFilter=ORDER_TABS.map(function(t){return t.key}).find(function(k){return counts[k]>0})||'baru';
  }
  var bar=document.createElement('div');bar.className='order-tabs';
  ORDER_TABS.forEach(function(t){
    var b=document.createElement('button');b.type='button';
    b.className='order-tab'+(orderFilter===t.key?' on':'');
    b.innerHTML=esc(t.label)+' <span class="ot-count">'+counts[t.key]+'</span>'+(t.key==='baru'&&verifCount?'<span class="ot-verif">'+verifCount+' verifikasi</span>':'');
    b.addEventListener('click',function(){orderFilter=t.key;renderAdminOrders(to);});
    bar.appendChild(b);
  });
  to.appendChild(bar);
  var list=adminOrders.filter(function(o){return o.statusKey===orderFilter});
  if(orderFilter==='baru'){
    list.sort(function(a,b){
      var av=a.payStatus==='Menunggu Verifikasi'?0:1;
      var bv=b.payStatus==='Menunggu Verifikasi'?0:1;
      return av-bv;
    });
  }
  if(!list.length){
    var p=document.createElement('p');
    p.style.cssText='font-size:14px;color:#666;margin-top:6px';
    p.textContent='Tidak ada pesanan di bagian ini.';
    to.appendChild(p);
    return;
  }
  list.forEach(function(o){to.appendChild(buildOrderCard(o))});
}

/* Label risiko keaslian bukti bayar dari server (heuristik — bukan vonis). */
function proofCheckHTML(o){
  var c=o.proofCheck;if(!c)return '<div class="proof-check sedang"><strong>Cek keaslian bukti:</strong> belum diperiksa (bukti lama). Tetap cocokkan nominal & mutasi manual.</div>';
  var h='<div class="proof-check '+esc(c.level||'sedang')+'"><strong>Cek keaslian bukti: '+esc(c.label||'')+'</strong>';
  if(c.width)h+='<br>'+esc(c.format||'')+' '+c.width+'×'+c.height+' • '+Math.round((c.bytes||0)/1024)+' KB';
  if(c.reasons&&c.reasons.length)h+='<br>• '+c.reasons.map(esc).join('<br>• ');
  h+='<br><span style="opacity:.75">Bantuan heuristik, bukan bukti pasti — tetap cocokkan nominal & mutasi rekening sebelum verifikasi.</span></div>';
  return h;
}
function buildOrderCard(o){
    var d=document.createElement('div');d.className='order-item';
    var h='<div style="font-size:12.5px;font-weight:800;letter-spacing:.03em;color:#8E1414;margin-bottom:6px">'+esc(fmtTanggal(o.ts))+'</div>';
    h+='<div style="white-space:pre-wrap">'+esc(orderText(o))+'</div>';
    if(o.statusKey==='batal')h+='<div style="font-size:12px;font-weight:800;color:#b00;margin-top:6px">Dibatalkan'+(o.cancelReason?' — '+esc(o.cancelReason):'')+(o.cancelledAt?' • '+esc(fmtTanggal(o.cancelledAt)):'')+'</div>';
    if(o.proof)h+='<div style="font-size:12px;font-weight:800;margin-top:8px">Bukti Bayar:</div><img class="proof-thumb" src="'+esc(safeImg(o.proof))+'" alt="Bukti bayar '+esc(o.number)+'" title="Ketuk untuk memperbesar"><div class="proof-zoom-hint">Ketuk gambar untuk melihat ukuran besar</div>'+proofCheckHTML(o);
    h+='<label style="font-size:12px;font-weight:800">Nomor Resi (wajib diisi untuk status Dikirim)</label><input data-resi value="'+esc(o.resi||'')+'" placeholder="Contoh: JP1234567890">';
    h+='<div class="admin-btns">';
    if(o.payStatus==='Menunggu Verifikasi')h+='<button class="primary" data-act="verify">Verifikasi Pembayaran</button><button class="danger" data-act="reject">Tolak Bukti</button>';
    if(o.status==='Baru')h+='<button data-act="process">Tandai Diproses</button>';
    if(o.status==='Diproses')h+='<button class="primary" data-act="ship">Tandai Dikirim</button>';
    if(o.status==='Dikirim')h+='<button class="primary" data-act="done">Tandai Selesai</button>';
    if(o.status==='Selesai')h+='<span style="font-size:12px;font-weight:800;color:#137333">Pesanan selesai</span>';
    if(o.status!=='Selesai'&&o.status!=='Batal')h+='<button class="danger" data-act="cancel">Batalkan</button>';
    h+='</div>';
    d.innerHTML=h;
    d.querySelectorAll('[data-act]').forEach(function(b){b.addEventListener('click',function(){adminOrderAction(o,b.dataset.act,b)})});
    return d;
}
function buildSrvProducts(){
  return srvProducts.map(function(raw){
    var mp=products.find(function(p){return String(p.id)===String(raw.id)});
    if(!mp)return raw;
    var cp={};Object.keys(mp.colorPhotos||{}).forEach(function(c){if(mp.colorPhotos[c])cp[c]=mp.colorPhotos[c]});
    var variants=[];mp.sizes.forEach(function(s){mp.colors.forEach(function(c){variants.push({size:s,color:c,stock:mp.stock[c+'|'+s]||0})})});
    var out={};Object.keys(raw).forEach(function(k){out[k]=raw[k]});
    out.name=mp.name;out.price=mp.price;out.imageKey=mp.img;out.colorPhotos=cp;out.gallery=(mp.gallery||[]).slice();out.variants=variants;
    return out;
  });
}
function galRowsHtml(values){return (values||[]).map(function(v){return '<div class="gal-row"><input data-gal value="'+esc(v)+'" placeholder="data URL / path foto"><button type="button" class="gal-del" aria-label="Hapus foto">&times;</button></div>'}).join('')}
function galEditorHtml(values){return '<div class="gal-rows">'+galRowsHtml(values)+'</div><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><input type="file" accept="image/*" multiple class="gal-file" style="border:0;padding:4px 0;width:auto"><button type="button" class="gal-add" style="padding:8px 12px;border:1.5px solid #0C0A08;background:#fff;font-weight:700;cursor:pointer">+ Baris Foto</button></div>'}
function bindGalEditor(box){
  if(!box)return;
  box.querySelectorAll('.gal-del').forEach(function(b){if(b.dataset.bound)return;b.dataset.bound='1';b.addEventListener('click',function(){b.parentElement.remove()})});
  var add=box.querySelector('.gal-add');if(add&&!add.dataset.bound){add.dataset.bound='1';add.addEventListener('click',function(){var w=box.querySelector('.gal-rows');var tmp=document.createElement('div');tmp.innerHTML=galRowsHtml(['']);w.appendChild(tmp.firstChild);bindGalEditor(box)})}
  var fi=box.querySelector('.gal-file');if(fi&&!fi.dataset.bound){fi.dataset.bound='1';fi.addEventListener('change',function(){var files=Array.prototype.slice.call(fi.files||[]);fi.value='';files.forEach(function(f){var rd=new FileReader();rd.onload=function(){var w=box.querySelector('.gal-rows');var tmp=document.createElement('div');tmp.innerHTML=galRowsHtml([rd.result]);w.appendChild(tmp.firstChild);bindGalEditor(box);toast('Foto galeri ditambahkan — jangan lupa Simpan')};rd.readAsDataURL(f)})})}
}
function readGal(box){var out=[];if(!box)return out;box.querySelectorAll('[data-gal]').forEach(function(inp){var v=inp.value.trim();if(v)out.push(v)});return out}
/* ============ ADMIN: KELOLA JURNAL ============
 * Jurnal dinamis disimpan di server (KV journals) lewat
 * POST admin/save-journals — array utuh, pola sama dengan save-products.
 * 4 artikel statis bawaan halaman tidak bisa diedit dari sini. */
function saveJournals(list,msg){
  return api('admin/save-journals',{adminPin:adminPin,body:{journals:list}}).then(function(j){
    srvJournals=j.journals||list;
    if(window.renderJournalHome)window.renderJournalHome();
    renderAdmin();toast(msg);
  }).catch(function(e){toast(e.message);reloadAdmin().catch(function(){});});
}
function journalFormHtml(j){
  j=j||{};
  return '<label>Judul jurnal</label><input data-jf="title" placeholder="cth: Cara Rawat Hoodie Biar Nggak Pudar" value="'+esc(j.title||'')+'">'
  +'<label>Ringkasan (tampil di kartu)</label><textarea data-jf="summary" rows="2" placeholder="Satu-dua kalimat pembuka">'+esc(j.summary||'')+'</textarea>'
  +'<label>Isi jurnal (pisahkan paragraf dengan baris kosong)</label><textarea data-jf="body" rows="8" placeholder="Tulis isi artikelnya di sini...">'+esc(j.body||'')+'</textarea>'
  +(j.image?'<img src="'+esc(j.image)+'" alt="" style="width:100%;max-height:180px;object-fit:cover;display:block;margin:8px 0">':'')
  +'<label>Foto jurnal (upload file, maks ±1,5 MB)</label><input type="file" accept="image/*" data-jf="imgfile" style="border:0;padding:4px 0">'
  +'<label>atau URL foto (kosongkan kalau upload file / tidak ganti foto)</label><input data-jf="imgurl" placeholder="https://...">';
}
function readJournalForm(box,existing){
  var q=function(sel){return box.querySelector(sel)};
  var title=q('[data-jf="title"]').value.trim();
  var body=q('[data-jf="body"]').value.trim();
  if(!title){toast('Judul jurnal wajib diisi');return null}
  if(!body){toast('Isi jurnal wajib diisi');return null}
  var url=q('[data-jf="imgurl"]').value.trim();
  return {
    id:(existing&&existing.id)||undefined,
    slug:(existing&&existing.slug)||undefined,
    title:title,
    summary:q('[data-jf="summary"]').value.trim(),
    body:body,
    image:url||box._journalImg||(existing&&existing.image)||'',
    createdAt:(existing&&existing.createdAt)||undefined
  };
}
function bindJournalImg(box){
  var fi=box.querySelector('[data-jf="imgfile"]');
  if(!fi)return;
  fi.addEventListener('change',function(){
    var f=fi.files&&fi.files[0];if(!f)return;
    if(f.size>1500000){toast('Foto terlalu besar — pakai foto di bawah ±1,5 MB');fi.value='';return}
    var rd=new FileReader();
    rd.onload=function(){box._journalImg=rd.result;toast('Foto jurnal siap — klik Simpan')};
    rd.readAsDataURL(f);
  });
}
function renderAdminJournals(){
  var tj=document.getElementById('tab-journals');if(!tj)return;
  tj.innerHTML='';
  var box=document.createElement('div');box.className='admin-item';
  box.style.cssText='border:1.5px dashed #8E1414;padding:12px;margin-bottom:14px';
  box.innerHTML='<h3 style="margin:0 0 10px;font-size:14px;letter-spacing:.08em">+ TAMBAH JURNAL BARU</h3>'
    +journalFormHtml(null)
    +'<button class="btn-black" data-jadd style="margin-top:10px;width:100%">+ Tambah Jurnal</button>'
    +'<p style="font-size:11.5px;color:#777;margin:8px 0 0">Jurnal baru langsung tampil paling depan di Latest Journal beranda dan halaman #journal. Empat artikel bawaan tetap tampil sesudahnya.</p>';
  tj.appendChild(box);
  bindJournalImg(box);
  box.querySelector('[data-jadd]').addEventListener('click',function(){
    var j=readJournalForm(box,null);if(!j)return;
    saveJournals([j].concat(srvJournals),'Jurnal baru tersimpan: '+j.title);
  });
  if(!srvJournals.length){
    var p=document.createElement('p');
    p.style.cssText='font-size:14px;color:#666';
    p.textContent='Belum ada jurnal tambahan. Empat artikel bawaan tetap tampil di toko.';
    tj.appendChild(p);
  }
  srvJournals.forEach(function(j,idx){
    var d=document.createElement('details');d.className='admin-item';
    d.innerHTML='<summary style="cursor:pointer;font-weight:800;min-height:36px;display:flex;align-items:center">'+esc(j.title)+'</summary>'
      +'<p style="font-size:11.5px;color:#777;margin:4px 0">Alamat: #journal/'+esc(j.slug)+'</p>'
      +journalFormHtml(j)
      +'<div style="display:flex;gap:8px;margin-top:10px"><button class="btn-black" data-jsave style="flex:1">Simpan Jurnal</button>'
      +'<button class="btn-black" data-jdel style="background:#8E1414">Hapus</button></div>';
    tj.appendChild(d);
    bindJournalImg(d);
    d.querySelector('[data-jsave]').addEventListener('click',function(){
      var upd=readJournalForm(d,j);if(!upd)return;
      var list=srvJournals.slice();list[idx]=upd;
      saveJournals(list,'Jurnal tersimpan: '+upd.title);
    });
    d.querySelector('[data-jdel]').addEventListener('click',function(){
      if(!confirm('Hapus jurnal "'+j.title+'"?'))return;
      var list=srvJournals.slice();list.splice(idx,1);
      saveJournals(list,'Jurnal dihapus: '+j.title);
    });
  });
}
/* ============ ADMIN: FLASH SALE / DISKON ============
 * Admin mengatur aturan promo: semua produk atau satu produk, persen
 * diskon ATAU harga diskon langsung, jam mulai-selesai, batas stok
 * promo opsional. Harga efektif dihitung server (checkout) dan
 * dicerminkan di etalase; di luar jadwal harga balik normal sendiri.
 * Array aturan utuh disimpan lewat POST admin/save-flash-sale. */
var flashEditId=null;
function dtLocalVal(ms){
  var d=new Date(ms);function pad(n){return (n<10?'0':'')+n}
  return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+'T'+pad(d.getHours())+':'+pad(d.getMinutes());
}
function flashRuleStatus(r){
  var now=nowSrv();
  if(r.enabled===false)return 'Nonaktif';
  if(flashRemaining(r)===0)return 'Kuota habis';
  if(now<r.startsAt)return 'Terjadwal';
  if(now<r.endsAt)return 'Berlangsung';
  return 'Selesai';
}
function flashRuleLabel(r){
  var target=r.scope==='product'?((prodById(r.productId)||{}).name||('Produk #'+r.productId)):'Semua produk';
  var disc=r.salePrice!==null&&r.salePrice!==undefined?('harga '+rp(r.salePrice)):('diskon '+r.percent+'%');
  var kuota=r.stockLimit!==null&&r.stockLimit!==undefined?(' • terjual '+(r.sold||0)+'/'+r.stockLimit):(' • terjual '+(r.sold||0));
  return target+' — '+disc+kuota;
}
function saveFlash(list,msg){
  return api('admin/save-flash-sale',{adminPin:adminPin,body:{flashSale:list}}).then(function(j){
    setFlash(j);flashEditId=null;
    renderProducts();renderCart();renderSummary();renderAdmin();toast(msg);
  }).catch(function(e){toast(e.message);});
}
function renderAdminFlash(){
  var tf=document.getElementById('tab-flash');if(!tf)return;
  var editing=flashEditId?flashSale.find(function(r){return r.id===flashEditId}):null;
  var now=nowSrv();
  var prodOpts=products.map(function(p){return '<option value="'+p.id+'"'+(editing&&editing.scope==='product'&&Number(editing.productId)===Number(p.id)?' selected':'')+'>'+esc(p.name)+' — '+rp(p.price)+'</option>'}).join('');
  var listHtml=flashSale.length?flashSale.map(function(r){
    return '<div class="admin-item"><strong>'+esc(flashRuleLabel(r))+'</strong>'
    +'<div style="font-size:12.5px;color:#555;margin-top:4px">Status: <strong>'+flashRuleStatus(r)+'</strong><br>'
    +esc(fmtTanggal(r.startsAt))+' s/d '+esc(fmtTanggal(r.endsAt))+'</div>'
    +'<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">'
    +'<button class="btn-black" data-fedit="'+esc(r.id)+'" style="padding:8px 14px;font-size:13px">Edit</button>'
    +'<button class="btn-black" data-ftoggle="'+esc(r.id)+'" style="padding:8px 14px;font-size:13px">'+(r.enabled===false?'Aktifkan':'Nonaktifkan')+'</button>'
    +'<button class="btn-black" data-fdel="'+esc(r.id)+'" style="padding:8px 14px;font-size:13px;background:#8E1414">Hapus</button>'
    +'</div></div>';
  }).join(''):'<p style="font-size:14px;color:#666">Belum ada flash sale. Buat aturan pertama di bawah.</p>';
  tf.innerHTML='<h3 style="color:#3E2F23;font-size:13px;letter-spacing:.12em">Flash Sale / Diskon</h3>'
  +listHtml
  +'<div class="admin-item" style="border:1.5px dashed #8E1414;padding:12px;margin-top:14px">'
  +'<h3 style="margin:0 0 10px;font-size:14px;letter-spacing:.08em">'+(editing?'EDIT FLASH SALE':'+ BUAT FLASH SALE')+'</h3>'
  +'<label>Berlaku untuk</label><select id="fsScope"><option value="all"'+(!editing||editing.scope==='all'?' selected':'')+'>Semua produk</option><option value="product"'+(editing&&editing.scope==='product'?' selected':'')+'>Satu produk saja</option></select>'
  +'<div id="fsProdWrap"><label>Pilih produk</label><select id="fsProduct">'+prodOpts+'</select></div>'
  +'<label>Persen diskon (%) — harga coret &amp; harga diskon terhitung otomatis</label><input id="fsPercent" type="number" min="1" max="95" step="any" placeholder="cth: 20" value="'+(editing&&editing.percent!==null&&editing.percent!==undefined?editing.percent:'')+'">'
  +'<label>ATAU harga diskon langsung (Rp) — kosongkan kalau pakai persen</label><input id="fsSalePrice" type="number" min="1" placeholder="cth: 99000" value="'+(editing&&editing.salePrice!==null&&editing.salePrice!==undefined?editing.salePrice:'')+'">'
  +'<p id="fsPreview" style="font-size:12.5px;color:#8E1414;font-weight:700;margin:6px 0 0"></p>'
  +'<label>Mulai (tanggal &amp; jam, waktu perangkat/WIB)</label><input id="fsStart" type="datetime-local" value="'+dtLocalVal(editing?editing.startsAt:now)+'">'
  +'<label>Selesai (tanggal &amp; jam) — lewat jam ini harga balik normal sendiri</label><input id="fsEnd" type="datetime-local" value="'+dtLocalVal(editing?editing.endsAt:now+2*3600000)+'">'
  +'<label>Batas stok promo (unit, kosongkan = tanpa batas)</label><input id="fsStock" type="number" min="1" placeholder="cth: 20" value="'+(editing&&editing.stockLimit!==null&&editing.stockLimit!==undefined?editing.stockLimit:'')+'">'
  +'<label style="display:flex;gap:8px;align-items:center;margin-top:8px"><input type="checkbox" id="fsEnabled" style="width:auto"'+(!editing||editing.enabled!==false?' checked':'')+'> Aktifkan aturan ini</label>'
  +'<button class="btn-black" id="fsSave" style="margin-top:10px;width:100%">'+(editing?'Simpan Perubahan Flash Sale':'+ Buat Flash Sale')+'</button>'
  +(editing?'<button class="btn-black" id="fsCancel" style="margin-top:8px;width:100%;background:#555">Batal Edit</button>':'')
  +'<p style="font-size:11.5px;color:#777;margin:8px 0 0">Harga di etalase berubah otomatis pas jam mulai dan balik normal pas selesai. Checkout selalu dihitung server, jadi harga promo tidak bisa dimanipulasi pembeli. Unit di luar batas stok promo kena harga normal.</p>'
  +'</div>';
  var q=function(id){return tf.querySelector(id)};
  function syncScope(){q('#fsProdWrap').style.display=q('#fsScope').value==='product'?'':'none';preview();}
  function preview(){
    var pct=Number(q('#fsPercent').value)||0,sp=Number(q('#fsSalePrice').value)||0;
    var el=q('#fsPreview');if(!el)return;
    if(sp>0){el.textContent='Harga diskon langsung: '+rp(sp)+(q('#fsScope').value==='all'?' untuk semua produk (harus di bawah harga produk termurah)':'');return;}
    if(pct>0){
      if(q('#fsScope').value==='product'){
        var p=prodById(q('#fsProduct').value);
        if(p)el.textContent=p.name+': '+rp(p.price)+' → '+rp(Math.round(p.price*(100-pct)/100))+' (-'+pct+'%)';
      }else el.textContent='Semua produk diskon '+pct+'% dari harga normalnya.';
      return;
    }
    el.textContent='';
  }
  q('#fsScope').addEventListener('change',syncScope);
  ['#fsPercent','#fsSalePrice','#fsProduct'].forEach(function(id){q(id).addEventListener('input',preview);q(id).addEventListener('change',preview);});
  syncScope();
  q('#fsSave').addEventListener('click',function(){
    var scope=q('#fsScope').value;
    var pct=q('#fsPercent').value.trim(),sp=q('#fsSalePrice').value.trim();
    if(!pct&&!sp){toast('Isi persen diskon atau harga diskon langsung');return;}
    var start=new Date(q('#fsStart').value).getTime(),end=new Date(q('#fsEnd').value).getTime();
    if(!start||!end||end<=start){toast('Jam selesai harus setelah jam mulai');return;}
    var rule={
      id:editing?editing.id:('fs-'+Date.now()),
      scope:scope,
      productId:scope==='product'?Number(q('#fsProduct').value):null,
      percent:pct?Number(pct):null,
      salePrice:sp?Number(sp):null,
      startsAt:start,endsAt:end,
      stockLimit:q('#fsStock').value.trim()?Number(q('#fsStock').value):null,
      enabled:q('#fsEnabled').checked
    };
    var list=editing?flashSale.map(function(r){return r.id===editing.id?rule:r}):flashSale.concat([rule]);
    saveFlash(list,editing?'Flash sale tersimpan':'Flash sale dibuat — etalase menyesuaikan jadwalnya');
  });
  var cancel=q('#fsCancel');
  if(cancel)cancel.addEventListener('click',function(){flashEditId=null;renderAdminFlash();});
  tf.querySelectorAll('[data-fedit]').forEach(function(b){b.addEventListener('click',function(){flashEditId=b.dataset.fedit;renderAdminFlash();});});
  tf.querySelectorAll('[data-ftoggle]').forEach(function(b){b.addEventListener('click',function(){
    var list=flashSale.map(function(r){if(r.id!==b.dataset.ftoggle)return r;var c={};Object.keys(r).forEach(function(k){c[k]=r[k]});c.enabled=r.enabled===false;return c;});
    saveFlash(list,'Status flash sale diperbarui');
  });});
  tf.querySelectorAll('[data-fdel]').forEach(function(b){b.addEventListener('click',function(){
    saveFlash(flashSale.filter(function(r){return r.id!==b.dataset.fdel}),'Flash sale dihapus');
  });});
}
function renderAdmin(){

  var tp=document.getElementById('tab-products');tp.innerHTML='';
  var npBox=document.createElement('div');npBox.className='admin-item';npBox.style.cssText='border:1.5px dashed #8E1414;padding:12px;margin-bottom:14px';
  npBox.innerHTML='<h3 style="margin:0 0 10px;font-size:14px;letter-spacing:.08em">+ TAMBAH PRODUK BARU</h3>'+
  '<label>Nama produk</label><input id="npName" placeholder="cth: Kaos Skull Baru">'+
  '<label>Harga (Rp)</label><input id="npPrice" type="number" min="0" placeholder="cth: 199000">'+
  '<label>Harga coret (Rp, kosongkan kalau tidak promo)</label><input id="npOrig" type="number" min="0" placeholder="cth: 249000">'+
  '<label>Kategori (tinggal pilih, menentukan filter toko)</label><select id="npCatSel"><option value="Kaos">Kaos</option><option value="Longsleeve">Longsleeve</option><option value="Kemeja">Kemeja</option><option value="Hoodie">Hoodie</option><option value="Crewneck">Crewneck</option><option value="Jaket">Jaket</option><option value="Topi">Topi</option><option value="Aksesoris">Aksesoris</option></select>'+
  '<p style="font-size:11.5px;color:#777;margin:6px 0 0">Department otomatis ngikut kategori: Topi/Aksesoris = Accessories; Hoodie/Crewneck/Jaket = Outerwear; Kaos/Longsleeve/Kemeja = Tops.</p>'+
  '<label>Deskripsi</label><textarea id="npDesc" rows="2" placeholder="Deskripsi singkat produk"></textarea>'+
  '<label>Foto utama (data URL / path)</label><input id="npImg" placeholder="Pilih file foto di bawah, atau tempel data URL"><input type="file" accept="image/*" id="npImgFile" style="border:0;padding:4px 0">'+
  '<label>Foto galeri (boleh banyak — tampil jadi thumbnail yang bisa diklik di halaman produk)</label><div id="npGal">'+galEditorHtml([])+'</div>'+
  '<label>Ukuran (pisahkan koma)</label><input id="npSizes" value="S,M,L,XL">'+
  '<label>Warna (pisahkan koma)</label><input id="npColors" value="Hitam">'+
  '<label>Warna contoh (swatch)</label><input id="npHex" type="color" value="#26221f" style="height:38px;padding:2px">'+
  '<label>Stok per varian (ukuran x warna)</label><input id="npStock" type="number" min="0" value="10">'+
  '<label>Berat (gram)</label><input id="npWeight" type="number" min="0" value="400">'+
  '<label style="display:flex;gap:8px;align-items:center;margin-top:8px"><input type="checkbox" id="npFeatured" style="width:auto"> Tampilkan di Featured</label>'+
  '<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="npFlash" style="width:auto"> Flash Sale (status Limited di filter)</label>'+
  '<button class="btn-black" id="npAdd" style="margin-top:10px;width:100%">+ Tambah Produk</button>';
  tp.appendChild(npBox);
  var npCatSel=npBox.querySelector('#npCatSel');
  npBox.querySelector('#npImgFile').addEventListener('change',function(){var f=this.files&&this.files[0];if(!f)return;var rd=new FileReader();rd.onload=function(){npBox.querySelector('#npImg').value=rd.result};rd.readAsDataURL(f)});
  bindGalEditor(npBox.querySelector('#npGal'));
  npBox.querySelector('#npAdd').addEventListener('click',function(){
    var q=function(id){return npBox.querySelector(id)};
    var name=q('#npName').value.trim();if(!name){toast('Nama produk wajib diisi');return}
    var price=Number(q('#npPrice').value)||0;if(!(price>0)){toast('Harga wajib diisi');return}
    var cat=npCatSel.value;
    if(!cat){toast('Kategori wajib dipilih');return}
    var sizes=q('#npSizes').value.split(',').map(function(s){return s.trim()}).filter(Boolean);if(!sizes.length)sizes=['All Size'];
    var cols=q('#npColors').value.split(',').map(function(s){return s.trim()}).filter(Boolean);if(!cols.length)cols=['Hitam'];
    var hex=q('#npHex').value||'#26221f';
    var stk=Math.max(0,Number(q('#npStock').value)||0);
    var variants=[];sizes.forEach(function(s){cols.forEach(function(c){variants.push({size:s,color:c,stock:stk})})});
    var newId=srvProducts.reduce(function(m,p){return Math.max(m,Number(p.id)||0)},0)+1;
    var orig=Number(q('#npOrig').value)||0;
    var np={id:newId,name:name,price:price,originalPrice:orig>price?orig:null,description:q('#npDesc').value.trim(),category:cat,imageKey:q('#npImg').value.trim(),colorPhotos:{},gallery:readGal(q('#npGal')),sizes:sizes,colors:cols.map(function(c){return{name:c,hex:hex}}),variants:variants,weightGrams:Number(q('#npWeight').value)||400,isFlashSale:q('#npFlash').checked,featured:q('#npFeatured').checked};
    srvProducts.push(np);setSrvProducts(srvProducts);
    api('admin/save-products',{adminPin:adminPin,body:{products:buildSrvProducts()}}).then(function(j){
      if(j.products)setSrvProducts(j.products);
      renderProducts();renderCart();renderAdmin();toast('Produk baru tersimpan: '+name);
    });
  });
  products.forEach(function(p){
    var d=document.createElement('details');d.className='admin-item';
    var stockInputs=Object.keys(p.stock).map(function(k){return '<label style="font-size:12px">'+esc(k.replace('|',' / '))+'</label><input type="number" min="0" data-stock="'+esc(k)+'" value="'+p.stock[k]+'">'}).join('');
    d.innerHTML='<summary style="cursor:pointer;font-weight:800;min-height:36px;display:flex;align-items:center">'+esc(p.name)+' — '+rp(p.price)+'</summary>'+
    '<label>Nama produk</label><input data-f="name" value="'+esc(p.name)+'">'+
    '<label>Harga (Rp)</label><input data-f="price" type="number" value="'+p.price+'">'+
    '<label>Foto utama (data URL / path)</label><input data-f="img" value="'+esc(p.img)+'">'+
    '<label>Foto per warna (kosongkan = pakai foto utama)</label>'+
    p.colors.map(function(c){return '<label style="font-size:12px">Warna '+esc(c)+'</label><input data-cp="'+esc(c)+'" value="'+esc((p.colorPhotos||{})[c]||'')+'" placeholder="Foto utama"><input type="file" accept="image/*" data-cpf="'+esc(c)+'" style="border:0;padding:4px 0">'}).join('')+
    '<label>Foto galeri (boleh banyak — tampil jadi thumbnail yang bisa diklik di halaman produk)</label><div class="gal-ed">'+galEditorHtml(p.gallery||[])+'</div>'+
    '<div>'+stockInputs+'</div>'+
    '<button class="btn-black prod-save" style="margin-top:8px">Simpan Produk</button>';
    bindGalEditor(d.querySelector('.gal-ed'));
    d.querySelector('.prod-save').addEventListener('click',function(){
      p.name=d.querySelector('[data-f="name"]').value;p.price=Number(d.querySelector('[data-f="price"]').value)||p.price;p.img=d.querySelector('[data-f="img"]').value;
      if(!p.colorPhotos)p.colorPhotos={};
      d.querySelectorAll('[data-cp]').forEach(function(inp){var v=inp.value.trim();if(v)p.colorPhotos[inp.dataset.cp]=v;else delete p.colorPhotos[inp.dataset.cp]});
      p.gallery=readGal(d.querySelector('.gal-ed'));
      d.querySelectorAll('[data-stock]').forEach(function(inp){p.stock[inp.dataset.stock]=Number(inp.value)||0});
      api('admin/save-products',{adminPin:adminPin,body:{products:buildSrvProducts()}}).then(function(j){
        if(j.products)setSrvProducts(j.products);
        renderProducts();renderCart();renderAdmin();toast('Produk tersimpan di server: '+p.name);
      }).catch(function(e){toast(e.message);});
    });
    d.querySelectorAll('[data-cpf]').forEach(function(fi){fi.addEventListener('change',function(){var file=fi.files&&fi.files[0];if(!file)return;var rd=new FileReader();rd.onload=function(){var inp=d.querySelector('[data-cp="'+fi.dataset.cpf+'"]');if(inp)inp.value=rd.result;toast('Foto warna '+fi.dataset.cpf+' siap — klik Simpan Produk')};rd.readAsDataURL(file)})});
    tp.appendChild(d);
  });
  var to=document.getElementById('tab-orders');
  renderAdminOrders(to);
  renderAdminFlash();
  renderAdminJournals();
  var ts=document.getElementById('tab-settings');
  var rateInputs=COURIERS.map(function(c){return '<div class="admin-item"><strong>'+esc(c[1])+'</strong>'+ZONES.map(function(z){return '<label style="font-size:12px">Tarif '+esc(ZONE_LABELS[z])+' / kg (Rp)</label><input type="number" min="0" data-rate="'+c[0]+'|'+z+'" value="'+((shipCfg.rates[c[0]]||{})[z]||0)+'">'}).join('')+'</div>'}).join('');
  var payInputs=['transfer','dana','ovo','gopay','qris'].map(function(k){return '<label style="font-size:12px">'+esc(PAY_LABELS[k])+' (teks tujuan pembayaran)</label><input data-paycfg="'+k+'" value="'+esc(payCfg[k]||'')+'">'}).join('');
  var dlP=payDeadlineParts();
  var dlInputs='<div style="display:flex;gap:8px">'
  +'<label style="font-size:12px;flex:1">Jam<input type="number" min="0" max="168" step="1" data-paycfg-deadline-h value="'+dlP.h+'"></label>'
  +'<label style="font-size:12px;flex:1">Menit<input type="number" min="0" max="59" step="1" data-paycfg-deadline-m value="'+dlP.m+'"></label>'
  +'<label style="font-size:12px;flex:1">Detik<input type="number" min="0" max="59" step="1" data-paycfg-deadline-s value="'+dlP.s+'"></label></div>'
  +'<p style="font-size:12px;color:#777;margin:8px 0 0">Pesanan yang belum bayar lewat batas ini otomatis dibatalkan dan stoknya kembali.</p>';
  ts.innerHTML='<h3 style="color:#3E2F23;font-size:13px;letter-spacing:.12em">Pengaturan Ongkir</h3>'+
  '<div class="admin-item"><label style="font-size:12px">Kota Asal Pengiriman</label><input data-set="originCity" value="'+esc(shipCfg.originCity||'')+'">'+
  '<label style="font-size:12px">Ambang Gratis Ongkir (Rp, 0 = nonaktif)</label><input type="number" min="0" data-set="freeThreshold" value="'+(shipCfg.freeThreshold||0)+'"></div>'+
  rateInputs+
  '<h3 style="color:#3E2F23;font-size:13px;letter-spacing:.12em;margin-top:16px">Tujuan Pembayaran (tampil di halaman pembayaran pembeli)</h3><div class="admin-item">'+payInputs+'</div>'+
  '<h3 style="color:#3E2F23;font-size:13px;letter-spacing:.12em;margin-top:16px">Batas Waktu Pembayaran</h3><div class="admin-item">'+dlInputs+'</div>'+
  '<button class="btn-black" id="saveSettings">Simpan Pengaturan</button>'+
  '<h3 style="color:#3E2F23;font-size:13px;letter-spacing:.12em;margin-top:20px">Keamanan Admin</h3><div class="admin-item">'+
  '<label style="font-size:12px">Email Pemilik (untuk lupa PIN)</label><input data-sec="email" type="email" value="'+esc(adminEmail)+'">'+
  '<label style="font-size:12px">PIN Saat Ini (wajib bila ganti PIN)</label><input data-sec="currentPin" type="password" autocomplete="off">'+
  '<label style="font-size:12px">PIN Baru (kosongkan jika tidak ganti)</label><input data-sec="newPin" type="password" autocomplete="off">'+
  '<label style="font-size:12px">Konfirmasi PIN Baru</label><input data-sec="newPin2" type="password" autocomplete="off">'+
  '<button class="btn-black" id="saveSecurity" style="margin-top:6px">Simpan Keamanan</button></div>';
  document.getElementById('saveSettings').addEventListener('click',function(){
    var cfg={originCity:shipCfg.originCity,freeThreshold:shipCfg.freeThreshold,rates:JSON.parse(JSON.stringify(shipCfg.rates))};
    ts.querySelectorAll('[data-set]').forEach(function(inp){if(inp.dataset.set==='originCity')cfg.originCity=inp.value.trim()||cfg.originCity;if(inp.dataset.set==='freeThreshold')cfg.freeThreshold=Math.max(0,Number(inp.value)||0)});
    ts.querySelectorAll('[data-rate]').forEach(function(inp){var parts=inp.dataset.rate.split('|');if(!cfg.rates[parts[0]])cfg.rates[parts[0]]={};cfg.rates[parts[0]][parts[1]]=Number(inp.value)||0});
    var pcfg={};ts.querySelectorAll('[data-paycfg]').forEach(function(inp){pcfg[inp.dataset.paycfg]=inp.value.trim()});
    function dlPart(sel,mx){var el=ts.querySelector(sel);var n=el?Number(el.value):NaN;return isFinite(n)?Math.min(mx,Math.max(0,Math.round(n))):0}
    pcfg.deadlineHours=dlPart('[data-paycfg-deadline-h]',168);pcfg.deadlineMinutes=dlPart('[data-paycfg-deadline-m]',59);pcfg.deadlineSeconds=dlPart('[data-paycfg-deadline-s]',59);
    api('admin/save-settings',{adminPin:adminPin,body:{shipCfg:cfg,payCfg:pcfg}}).then(function(j){
      if(j.shipCfg)shipCfg=j.shipCfg;if(j.payCfg)payCfg=j.payCfg;
      fillCouriers();renderSummary();toast('Pengaturan tersimpan di server');
    }).catch(function(e){toast(e.message);});
  });
  document.getElementById('saveSecurity').addEventListener('click',function(){
    var em=ts.querySelector('[data-sec="email"]').value.trim();
    var now=ts.querySelector('[data-sec="currentPin"]').value;
    var n1=ts.querySelector('[data-sec="newPin"]').value,n2=ts.querySelector('[data-sec="newPin2"]').value;
    var body={email:em};
    if(n1||n2){
      if(n1!==n2){toast('Konfirmasi PIN baru tidak sama.');return}
      if(n1.length<6){toast('PIN baru minimal 6 karakter.');return}
      if(!now){toast('Isi PIN saat ini untuk mengganti PIN.');return}
      body.currentPin=now;body.newPin=n1;
    }
    api('admin/change-pin',{adminPin:adminPin,body:body}).then(function(j){
      adminEmail=j.adminEmail||em;
      if(body.newPin){adminPin=body.newPin;
        /* Ganti PIN mencabut sesi semua perangkat — perangkat ini daftar ulang pakai PIN baru. */
        api('admin/session',{adminPin:body.newPin,method:'POST'}).catch(function(){});
      }
      toast('Keamanan admin tersimpan.');renderAdmin();
    }).catch(function(e){toast(e.message);});
  });
}
/* ============ INIT (hydrate dari server) ============ */
renderCart();renderSummary();
api('bootstrap',{method:'GET'}).then(function(j){
  setFlash(j);
  setSrvProducts(j.products||[]);ratings=j.ratings||[];srvJournals=j.journals||[];
  if(window.renderJournalHome)window.renderJournalHome();
  if(j.shipCfg)shipCfg=j.shipCfg;if(j.payCfg)payCfg=j.payCfg;
  renderProducts();fillCouriers();renderSummary();
  if(token){
    var tries=2;
    var tryMe=function(){
      return api('auth/me').then(function(m){me=m.buyer||null;}).catch(function(e){
        /* Hanya penolakan tegas sesi yang menghapus token (mirip admin).
         * Gagal jaringan / cold-start: coba lagi, token tetap disimpan —
         * pembeli tidak perlu masukin email+password lagi. */
        if(/Sesi tidak ditemukan|HTTP 401/i.test((e&&e.message)||'')){token=null;me=null;return;}
        if(tries>0){tries--;return new Promise(function(r){setTimeout(r,1500)}).then(tryMe);}
      });
    };
    return tryMe().then(function(){return refreshMyOrders();});
  }
}).catch(function(){toast('Gagal memuat data toko — cek koneksi lalu muat ulang halaman.');});

/* Pulihkan sesi admin perangkat ini (login sekali, diingat 30 hari).
 * Kredensial bisa datang dari localStorage (header) atau cookie server —
 * flag rs_admin_flag memberi tahu ada cookie sesi yang layak divalidasi.
 * Kegagalan jaringan TIDAK menghapus kredensial; hanya penolakan tegas
 * dari server yang membersihkannya, jadi koneksi jelek sesaat tidak
 * membuat pemilik terkunci di pintu PIN. */
function hasAdminFlagCookie(){return /(?:^|;\s*)rs_admin_flag=1/.test(document.cookie||'')}
function clearAdminFlagCookie(){document.cookie='rs_admin_flag=; Max-Age=0; Path=/';}
function tryRestoreSession(tries){
  if(adminAuthed)return Promise.resolve(true);
  if(!hasAdminFlagCookie())return Promise.resolve(false);
  return api('admin/state').then(function(j){
    adminAuthed=true;applyAdminState(j);return true;
  }).catch(function(e){
    if(/Sesi|PIN salah/i.test((e&&e.message)||'')){clearAdminFlagCookie();return false;}
    if(tries>0)return new Promise(function(r){setTimeout(r,1500)}).then(function(){return tryRestoreSession(tries-1)});
    return false;
  });
}
tryRestoreSession(2);
/* Dibuka langsung di alamat #admin (bookmark / refresh di halaman admin)
 * → tampilkan halaman admin, bukan beranda toko. */
if(location.hash==='#admin')showAdminPage();

