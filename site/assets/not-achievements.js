// Shows ten of the claims on /frankfurt-bullshit, picked at random on each load.
// Without JavaScript the first ten show, as the rest are marked hidden in the HTML.
(function () {
  var SHOWN = 10;
  var list = document.getElementById("claims");
  if (!list) return;

  var items = Array.prototype.slice.call(list.children);
  for (var i = items.length - 1; i > 0; i--) {
    var j = Math.floor(Math.random() * (i + 1));
    var swap = items[i];
    items[i] = items[j];
    items[j] = swap;
  }
  items.forEach(function (item, n) {
    item.hidden = n >= SHOWN;
    list.appendChild(item);
  });
})();
