
/* ============ HALAMAN JURNAL (#journal / #journal/<slug>) ============
 * Kumpulan jurnal dan artikelnya adalah halaman penuh dengan alamat hash
 * sendiri, pola yang sama dengan #admin: refresh tetap di halaman itu,
 * tombol Kembali browser balik ke halaman sebelumnya. Gambar artikel
 * memakai ulang src kartu jurnal di beranda (tidak ada base64 ganda). */
(function(){
  var ARTICLES=[
    {slug:'styling-kaos-grafis',title:'Styling Kaos Grafis Biar Nggak Norak',
     lead:'Kunci kaos grafis: satu statement piece per outfit. Padukan dengan celana polos dan sepatu bersih, biar grafisnya yang bicara paling keras.',
     body:[
      'Kaos grafis yang besar itu sudah jadi pusat perhatian dengan sendirinya. Kesalahan paling umum adalah menumpuknya dengan celana bermotif, jaket penuh patch, dan sepatu warna-warni sekaligus — hasilnya bukan berani, tapi berisik. Aturan sederhananya: satu statement piece per outfit. Kalau kaosnya yang bicara, biarkan sisanya diam.',
      'Pasangan paling aman untuk kaos grafis hitam adalah celana polos: denim hitam, cargo gelap, atau celana bahan lurus tanpa robekan berlebihan. Warna gelap di bawah membuat grafis di dada tetap jadi titik fokus, dan siluet keseluruhan terlihat tegas, bukan acak.',
      'Sepatu juga menentukan. Sneakers bersih warna hitam atau putih memberi kesan outfit ini memang disengaja, bukan asal ambil dari lemari. Sepatu yang kotor dan usang justru menarik perhatian ke bawah dan melemahkan grafisnya.',
      'Kalau mau layering, pilih outer polos seperti kemeja flanel terbuka, coach jacket, atau hoodie zip tanpa grafis besar di punggung. Biarkan kaosnya tetap terlihat di tengah. Aksesori cukup satu-dua: kalung rantai tipis atau topi polos sudah cukup, tidak perlu semuanya dipakai sekaligus.',
      'Intinya bukan mengurangi karakter, tapi memberi panggung. Grafis tengkorak yang kuat tidak butuh bantuan ornamen lain untuk terlihat keras — ia cuma butuh ruang.']},
    {slug:'panduan-ukuran-oversized-vs-regular',title:'Panduan Ukuran: Oversized vs Regular Fit',
     lead:'Ukur lingkar dada dan panjang badan sebelum memilih ukuran. Oversized memberi ruang gerak dan jatuh boxy; regular fit tampil lebih rapi di badan.',
     body:[
      'Salah ukuran adalah alasan nomor satu kaos bagus akhirnya cuma jadi penghuni lemari. Sebelum memilih, ukur dua hal dari kaos yang paling pas di badanmu: lingkar dada (dari ketiak ke ketiak, lalu kalikan dua) dan panjang badan dari bahu tertinggi sampai ujung bawah. Dua angka itu jauh lebih bisa dipegang daripada sekadar menebak S, M, atau L.',
      'Oversized fit memang dirancang jatuh lebih lebar di bahu dan badan, memberi siluet boxy khas streetwear. Pilihan ini cocok kalau kamu suka ruang gerak, sering layering, atau memang mengejar tampilan santai yang longgar. Tapi oversized bukan berarti naik dua ukuran dari biasanya — potongannya sudah dilebihkan dari pola, jadi ambil ukuran normalmu dulu.',
      'Regular fit mengikuti bentuk badan dengan lebih rapi: bahu pas, lengan tidak menjuntai, dan panjangnya berhenti di sekitar pinggul. Ini pilihan aman untuk tampilan bersih, dipakai ke kampus, kerja santai, atau dipadukan dengan celana bahan.',
      'Perhatikan juga panjangnya. Kaos oversized yang terlalu panjang akan terlihat seperti daster, sedangkan regular yang terlalu pendek akan terangkat setiap kali tangan naik. Kalau ragu di antara dua ukuran, untuk oversized ambil yang lebih kecil, untuk regular ambil yang lebih besar — kain heavyweight tidak banyak melar, jadi jangan berharap ia menyesuaikan diri.',
      'Terakhir, ingat bahan akan sedikit menyusut di cucian pertama kalau dicuci air panas. Cuci air dingin dan jemur teduh supaya ukuran yang sudah pas tetap pas.']},
    {slug:'merawat-sablon-heavyweight',title:'Merawat Sablon & Bahan Heavyweight Biar Awet',
     lead:'Balik kaos sebelum dicuci, pakai air dingin, dan jangan setrika langsung di atas sablon. Jemur di tempat teduh supaya warna heavyweight tetap pekat.',
     body:[
      'Sablon yang retak dan warna yang pudar biasanya bukan karena kualitas awalnya jelek, tapi karena cara mencucinya kasar. Kabar baiknya, merawat kaos sablon itu sederhana dan tidak butuh perlakuan khusus yang ribet.',
      'Pertama, selalu balik kaos sebelum masuk mesin cuci, sisi sablon menghadap ke dalam. Gesekan dengan pakaian lain dan dinding mesin adalah penyebab utama sablon mengelupas dan grafis terlihat kusam. Pisahkan juga dari pakaian beritsleting atau berkancing kasar yang bisa menggesek permukaan sablon.',
      'Kedua, pakai air dingin dan deterjen secukupnya. Air panas membuat serat katun heavyweight menyusut dan tinta sablon lebih cepat retak, sementara deterjen berlebihan meninggalkan residu yang membuat warna hitam terlihat keabu-abuan. Mode cuci lembut sudah lebih dari cukup untuk kaos.',
      'Ketiga, jemur di tempat teduh dengan posisi terbalik. Sinar matahari langsung adalah pemudar warna hitam nomor satu. Angin dan bayangan sudah cukup mengeringkan kain tebal, hanya butuh sedikit lebih lama.',
      'Terakhir, jangan pernah menyetrika langsung di atas sablon. Kalau harus menyetrika, balik kaosnya atau lapisi kain tipis di atas grafis, pakai suhu rendah sampai sedang. Dengan kebiasaan kecil ini, sablon tetap tajam dan bahan heavyweight tetap pekat bertahun-tahun.']},
    {slug:'kenapa-hitam-nggak-pernah-mati',title:'Kenapa Hitam Nggak Pernah Mati di Scene Ini',
     lead:'Hitam itu fondasi. Dari kaos, hoodie, sampai coach jacket — warna ini tidak pernah salah, di panggung maupun di jalanan.',
     body:[
      'Setiap scene punya warna kebesarannya, dan untuk musik keras serta jalanan, warna itu selalu hitam. Bukan karena ikut-ikutan, tapi karena hitam melakukan banyak hal sekaligus yang tidak bisa dilakukan warna lain.',
      'Hitam adalah kanvas terbaik untuk grafis. Tengkorak putih, tipografi tajam, atau ilustrasi detail semuanya terlihat paling kontras dan paling keras di atas dasar hitam. Di warna terang, grafis yang sama terlihat seperti stiker; di hitam, ia terlihat seperti pernyataan.',
      'Hitam juga praktis. Ia menyembunyikan noda keringat di tengah gig, tidak bertabrakan dengan apa pun di lemari, dan membuat outfit sederhana terlihat disengaja. Satu kaos hitam yang pas bisa dipakai ke latihan, ke panggung, sampai nongkrong setelahnya tanpa terlihat salah tempat.',
      'Ada juga soal identitas. Memakai hitam adalah bahasa visual yang langsung terbaca oleh sesama: ini orang yang paham scenenya. Dari era punk, metal, hardcore, sampai streetwear hari ini, bahasanya tidak pernah berubah, hanya potongan dan grafisnya yang berganti mengikuti zaman.',
      'Tren akan terus datang dan pergi — warna pastel, motif ramai, logo besar. Tapi fondasinya tetap sama. Selama masih ada panggung kecil dan jalanan yang bising, hitam tidak akan pernah mati.']}
  ];
  var page=document.getElementById('journalPage');
  var bodyEl=document.getElementById('journalBody');
  var backBtn=document.getElementById('journalBackBtn');
  if(!page||!bodyEl)return;
  var homeGrid=document.querySelector('#jurnal .journal-grid');
  var homeCards=document.querySelectorAll('#jurnal .jcard');
  /* Gambar 4 artikel statis diambil dari kartu beranda sebelum grid
   * digambar ulang dengan jurnal dinamis (base64 tidak diduplikat). */
  var STATIC_IMG=[],STATIC_ALT=[];
  homeCards.forEach(function(card){
    var img=card.querySelector('img');
    STATIC_IMG.push(img?img.getAttribute('src'):'');
    STATIC_ALT.push(img?img.getAttribute('alt'):'');
  });
  ARTICLES.forEach(function(a,i){a.image=STATIC_IMG[i]||'';a.alt=STATIC_ALT[i]||a.title;});
  function esc(t){return String(t==null?'':t).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');}
  /* Jurnal dinamis dari admin (bootstrap) tampil paling depan/terbaru,
   * sesudahnya 4 artikel statis bawaan. */
  function allArticles(){
    var dyn=(typeof srvJournals!=='undefined'&&Array.isArray(srvJournals))?srvJournals:[];
    var mapped=dyn.map(function(j){
      return {slug:j.slug,title:j.title,lead:j.summary||'',
        body:String(j.body||'').split(/\n\s*\n/).map(function(p){return p.trim()}).filter(Boolean),
        image:j.image||'',alt:j.title};
    });
    return mapped.concat(ARTICLES);
  }
  function cardHtml(a){
    return '<article class="jcard" data-slug="'+esc(a.slug)+'" role="link" tabindex="0">'
      +(a.image?'<img src="'+esc(a.image)+'" alt="'+esc(a.alt||a.title)+'">':'')
      +'<h3>'+esc(a.title)+'</h3><p>'+esc(a.lead)+'</p><div class="rule">Baca Jurnal</div></article>';
  }
  function bindCards(root){
    if(!root)return;
    root.querySelectorAll('.jcard').forEach(function(card){
      function go(){location.hash='#journal/'+card.getAttribute('data-slug');}
      card.addEventListener('click',go);
      card.addEventListener('keydown',function(e){if(e.key==='Enter'||e.key===' '){e.preventDefault();go();}});
    });
  }
  /* Kartu Latest Journal di beranda: maks 4 terbaru dari gabungan. */
  function renderHome(){
    if(!homeGrid)return;
    homeGrid.innerHTML=allArticles().slice(0,4).map(cardHtml).join('');
    bindCards(homeGrid);
  }
  window.renderJournalHome=function(){
    renderHome();
    if(page.classList.contains('open'))route();
  };
  function renderList(){
    bodyEl.innerHTML='<h2 class="jp-title">Latest Journal</h2><div class="journal-grid">'
      +allArticles().map(cardHtml).join('')+'</div>';
    bindCards(bodyEl);
    backBtn.textContent='\u2190 Kembali ke Toko';
  }
  function renderArticle(a){
    var paras=a.body.map(function(t){return '<p>'+esc(t)+'</p>';}).join('');
    bodyEl.innerHTML='<article class="jp-article">'
      +(a.image?'<img src="'+esc(a.image)+'" alt="'+esc(a.alt||a.title)+'">':'')
      +'<h1>'+esc(a.title)+'</h1>'
      +(a.lead?'<p class="jp-lead">'+esc(a.lead)+'</p>':'')
      +paras+'<div class="rule">RAWSTATE Journal</div><a href="#journal"><button class="btn-outline" type="button">Lihat Jurnal Lainnya</button></a></article>';
    backBtn.textContent='\u2190 Semua Jurnal';
  }
  function route(){
    var h=location.hash;
    if(h==='#journal'||h.indexOf('#journal/')===0){
      var slug=h.slice('#journal/'.length);
      var a=null;
      allArticles().forEach(function(x){if(x.slug===slug)a=x;});
      if(h==='#journal'||!a)renderList();else renderArticle(a);
      page.classList.add('open');
      document.body.style.overflow='hidden';
      page.scrollTop=0;
    }else{
      page.classList.remove('open');
      if(location.hash!=='#admin')document.body.style.overflow='';
    }
  }
  backBtn.addEventListener('click',function(){
    if(location.hash.indexOf('#journal/')===0){location.hash='#journal';}
    else{history.pushState(null,'',location.pathname+location.search);route();}
  });
  window.addEventListener('hashchange',route);
  renderHome();
  route();
})();
