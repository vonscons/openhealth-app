// Runs first on both pages. In a browser tab it does nothing.
// Opened from a home screen, the page gets the whole screen: it goes on behind the clock, the camera and the home bar, and style.css keeps every word clear of them.
if (navigator.standalone === true || matchMedia("(display-mode: standalone)").matches) {
  document.documentElement.classList.add("installed");
  document.querySelector("meta[name=viewport]").content += ", viewport-fit=cover";
}
