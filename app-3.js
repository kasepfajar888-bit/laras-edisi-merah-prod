
/* ============ WEB PUSH — notif order baru ke perangkat admin ============ */
(function(){
  if('serviceWorker' in navigator){
    window.addEventListener('load',function(){
      navigator.serviceWorker.register('/sw.js').catch(function(){});
    });
  }
  function urlB64ToUint8(base64String){
    var padding='='.repeat((4-base64String.length%4)%4);
    var base64=(base64String+padding).replace(/-/g,'+').replace(/_/g,'/');
    var raw=window.atob(base64), arr=new Uint8Array(raw.length);
    for(var i=0;i<raw.length;i++)arr[i]=raw.charCodeAt(i);
    return arr;
  }
  function isIos(){return /iphone|ipad|ipod/i.test(navigator.userAgent);}
  function isStandalone(){return window.matchMedia('(display-mode: standalone)').matches||window.navigator.standalone===true;}
  function setPushUi(statusText,btnText,btnAction){
    var st=document.getElementById('pushStatus'),btn=document.getElementById('pushBtn');
    if(!st||!btn)return;
    st.textContent=statusText;
    if(btnText){btn.style.display='';btn.textContent=btnText;btn.onclick=btnAction;}
    else{btn.style.display='none';btn.onclick=null;}
  }
  function pushRefresh(){
    var st=document.getElementById('pushStatus');if(!st)return;
    if(!('serviceWorker' in navigator)||!('PushManager' in window)){
      if(isIos()&&!isStandalone()){
        setPushUi('Di iPhone: tap tombol Share di Safari → "Tambahkan ke Layar Utama" → buka RAWSTATE dari ikon baru itu → masuk Panel Admin → aktifkan notif di sini.',null,null);
      }else{
        setPushUi('Browser ini tidak mendukung notif push. Pakai Chrome (Android/desktop) atau Safari dari ikon Layar Utama (iPhone).',null,null);
      }
      return;
    }
    if(window.Notification&&Notification.permission==='denied'){
      setPushUi('Izin notifikasi DITOLAK di browser ini. Buka pengaturan situs di browser → Notifikasi → Izinkan, lalu buka lagi panel ini.',null,null);
      return;
    }
    navigator.serviceWorker.ready.then(function(reg){
      return reg.pushManager.getSubscription();
    }).then(function(sub){
      if(sub){
        setPushUi('Notif order baru: AKTIF di perangkat ini. Order masuk langsung muncul di layar depan.','Matikan',pushDisable);
      }else{
        setPushUi('Notif order baru: belum aktif di perangkat ini. Aktifkan supaya order masuk langsung muncul di layar depan HP admin.','Aktifkan',pushEnable);
      }
    }).catch(function(){
      setPushUi('Notif order baru: gagal memeriksa status perangkat ini.','Coba Lagi',pushRefresh);
    });
  }
  function pushEnable(){
    if(!window.Notification){toast('Browser ini tidak mendukung notifikasi.');return;}
    Notification.requestPermission().then(function(perm){
      if(perm!=='granted'){pushRefresh();toast('Izin notifikasi tidak diberikan.');return;}
      return navigator.serviceWorker.ready;
    }).then(function(reg){
      if(!reg)return;
      return api('push/vapid-public-key').then(function(j){
        return reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:urlB64ToUint8(j.publicKey)});
      });
    }).then(function(sub){
      if(!sub)return;
      return api('push/subscribe',{adminPin:adminPin,body:{subscription:sub.toJSON()}}).then(function(){
        toast('Notif order aktif di perangkat ini.');
        pushRefresh();
      });
    }).catch(function(e){toast('Gagal mengaktifkan notif: '+(e&&e.message?e.message:e));pushRefresh();});
  }
  function pushDisable(){
    navigator.serviceWorker.ready.then(function(reg){
      return reg.pushManager.getSubscription();
    }).then(function(sub){
      if(!sub){pushRefresh();return;}
      var ep=sub.endpoint;
      return sub.unsubscribe().then(function(){
        return api('push/unsubscribe',{adminPin:adminPin,body:{endpoint:ep}}).catch(function(){});
      });
    }).then(function(){toast('Notif order dimatikan di perangkat ini.');pushRefresh();})
    .catch(function(){pushRefresh();});
  }
  /* ---- Notif pesanan untuk PEMBELI (halaman pembayaran) ----
   * Langganan pembeli terpisah dari admin di server. Matikan di sini
   * hanya menghapus langganan pembeli di server — subscription browser
   * TIDAK di-unsubscribe, supaya notif admin di perangkat yang sama
   * (kalau ada) tidak ikut mati. */
  var BUYER_PUSH_FLAG='laras_merahprod_buyerpush';
  window.renderBuyerPushBox=function(o){
    var box=document.getElementById('buyerPushBox');
    if(!box||!o)return;
    function draw(html){box.innerHTML=html?'<div class="pay-instr" style="margin-top:12px">'+html+'</div>':'';}
    if(!('serviceWorker' in navigator)||!('PushManager' in window)){
      if(isIos()&&!isStandalone()){
        draw('Mau notif status pesanan? Di iPhone: tap Share di Safari → "Tambahkan ke Layar Utama" → buka RAWSTATE dari ikon itu, lalu aktifkan notif pesanan di halaman ini.');
      }else draw('');
      return;
    }
    if(window.Notification&&Notification.permission==='denied'){
      draw('Izin notifikasi ditolak di browser ini. Buka pengaturan situs → Notifikasi → Izinkan, lalu buka lagi halaman ini untuk notif status pesanan.');
      return;
    }
    navigator.serviceWorker.ready.then(function(reg){
      return reg.pushManager.getSubscription();
    }).then(function(sub){
      if(sub&&load(BUYER_PUSH_FLAG,null)){
        draw('<strong>Notif pesanan aktif</strong> di perangkat ini — kami kabari saat pembayaran terverifikasi dan saat paket dikirim. <button class="btn-outline" id="buyerPushOff" style="border-color:var(--brown);color:var(--brown);margin-top:8px">Matikan</button>');
        document.getElementById('buyerPushOff').addEventListener('click',function(){
          api('push/buyer-unsubscribe',{body:{endpoint:sub.endpoint}}).catch(function(){}).then(function(){
            save(BUYER_PUSH_FLAG,null);
            toast('Notif pesanan dimatikan di perangkat ini.');
            window.renderBuyerPushBox(o);
          });
        });
      }else{
        draw('<strong>Notif status pesanan</strong><br>Aktifkan biar kami kabari langsung di HP ini saat pembayaran terverifikasi dan saat paket dikirim.<br><button class="btn-black" id="buyerPushOn" style="margin-top:8px">Aktifkan notif pesanan</button>');
        document.getElementById('buyerPushOn').addEventListener('click',function(){
          if(!window.Notification){toast('Browser ini tidak mendukung notifikasi.');return;}
          Notification.requestPermission().then(function(perm){
            if(perm!=='granted'){toast('Izin notifikasi tidak diberikan.');window.renderBuyerPushBox(o);return null;}
            return navigator.serviceWorker.ready;
          }).then(function(reg){
            if(!reg)return null;
            return api('push/vapid-public-key').then(function(j){
              return reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:urlB64ToUint8(j.publicKey)});
            });
          }).then(function(sub2){
            if(!sub2)return null;
            return api('push/buyer-subscribe',{body:{subscription:sub2.toJSON(),orderNumber:o.number,email:o.email||'',phone:o.phone||''}});
          }).then(function(j){
            if(!j)return;
            save(BUYER_PUSH_FLAG,1);
            toast('Notif pesanan aktif. Cek notifikasi masuknya ya.');
            window.renderBuyerPushBox(o);
          }).catch(function(e){toast('Gagal mengaktifkan notif: '+(e&&e.message?e.message:e));});
        });
      }
    }).catch(function(){draw('');});
  };
  var adminPageEl=document.getElementById('adminPage');
  var adminUnlockedEl=document.getElementById('adminUnlocked');
  if(adminPageEl&&window.MutationObserver){
    var pushObs=new MutationObserver(function(){
      if(adminPageEl.classList.contains('open')&&adminUnlockedEl&&!adminUnlockedEl.classList.contains('hidden'))pushRefresh();
    });
    pushObs.observe(adminPageEl,{attributes:true,attributeFilter:['class']});
    if(adminUnlockedEl)pushObs.observe(adminUnlockedEl,{attributes:true,attributeFilter:['class']});
  }
})();
