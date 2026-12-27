(function () {
  "use strict";

  function pageInput(form) {
    return form && form.querySelector("input[data-page-input]");
  }

  // Pager buttons set the hidden page field before HTMX sends the request.
  document.addEventListener(
    "click",
    function (event) {
      var target = event.target;
      if (!target || !target.closest) return;
      var pager = target.closest("[data-page]");
      if (!pager) return;
      var formId = pager.getAttribute("data-form");
      var form = formId && document.getElementById(formId);
      var input = pageInput(form);
      if (input) input.value = pager.getAttribute("data-page");
    },
    true
  );

  // A filter change goes back to the first page.
  document.addEventListener(
    "change",
    function (event) {
      var target = event.target;
      if (!target || !target.matches || !target.matches("[data-filter]")) return;
      var form = target.closest("form");
      var input = pageInput(form);
      if (input) input.value = "1";
    },
    true
  );

  // Open the log dialog after HTMX fills it.
  document.addEventListener("htmx:afterSwap", function (event) {
    var target = event.target;
    var detail = event.detail || {};
    var insideDialog = target && target.closest && target.closest("#log-dialog-body");
    var isDialogTarget = detail.target && detail.target.id === "log-dialog-body";
    if (!insideDialog && !isDialogTarget) return;
    var dialog = document.getElementById("log-dialog");
    if (dialog && !dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
  });
})();
