
/* ============ ADMIN SESSION — tombol Keluar (cabut sesi perangkat) ============ */
(function(){
  var btn=document.getElementById('adminLogoutBtn');
  if(!btn)return;
  btn.addEventListener('click',function(){
    api('admin/logout',{method:'POST'}).catch(function(){}).then(function(){
      document.cookie='rs_admin_flag=; Max-Age=0; Path=/';
      adminPin='';adminAuthed=false;
      lockAdminView();
      toast('Sudah keluar. Perangkat ini tidak diingat lagi — masuk panel berikutnya pakai PIN.');
    });
  });
})();
