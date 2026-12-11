// Bookmarklet qui charge dist/replay-bookmarklet.js. Version lisible : la ligne à coller comme adresse du
// marque-page est dans charger-replay.txt (générée par « node bookmarklet/build.js »).
//
// Premier clic : choisir le fichier sur le disque ; il est lancé et gardé dans le navigateur (pour ce site).
// Clics suivants : la copie gardée est proposée ; « Annuler » permet d'en choisir une plus récente.
javascript:(function () {
  var K = 'replay:code';
  function run(code) { (0, eval)(code); }
  function pick() {
    var input = document.createElement('input');
    input.type = 'file';
    input.accept = '.js,text/javascript';
    input.onchange = function () {
      var f = input.files[0];
      if (!f) return;
      f.text().then(function (code) {
        try {
          localStorage.setItem(K, code);
          localStorage.setItem(K + ':date', f.name + ' du ' + new Date(f.lastModified).toLocaleString());
        } catch (e) { /* stockage plein ou interdit : on lance quand même */ }
        run(code);
      });
    };
    input.click();
  }
  var code = localStorage.getItem(K);
  if (code && confirm('Replay : lancer la version gardée (' + localStorage.getItem(K + ':date') + ') ?\n\n' +
      'Annuler = choisir un autre fichier.')) run(code);
  else pick();
})();
