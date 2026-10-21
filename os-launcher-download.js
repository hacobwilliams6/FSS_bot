"use strict";
module.exports = function serveFSRPLauncher(req, res, pathname, publicOrigin) {
  if (
    req.method !== "GET" ||
    pathname !== "/staff-os/launcher"
  ) {
    return false;
  }

  const origin = new URL(publicOrigin).origin;

  const allowedOrigin =
    /^https:\/\/[a-z0-9.-]+(?::\d{1,5})?$|^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/i;

  if (!allowedOrigin.test(origin)) {
    res.writeHead(503, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    });

    res.end(
      "Set PUBLIC_URL to your current HTTPS FSRP website address, then restart the website."
    );

    return true;
  }

  const lines = [
    "@echo off",
    "setlocal",
    'set "FSRP_STAFF_URL=' + origin + '/dashboard"',
  ];

  const locations = [
    "%ProgramFiles(x86)%",
    "%ProgramFiles%",
    "%LocalAppData%",
  ];

  const browsers = [
    "Microsoft\\Edge\\Application\\msedge.exe",
    "Google\\Chrome\\Application\\chrome.exe",
  ];

  for (const location of locations) {
    for (const browser of browsers) {
      const executable = location + "\\" + browser;

      lines.push(
        'if exist "' + executable + '" (',
        '  start "" "' +
          executable +
          '" "--app=%FSRP_STAFF_URL%" --window-size=1280,800',
        "  exit /b",
        ")"
      );
    }
  }

  // Use the default browser if Edge or Chrome is unavailable.
  lines.push(
    'start "" "%FSRP_STAFF_URL%"',
    "exit /b"
  );

  res.writeHead(200, {
    "Content-Type": "application/octet-stream",
    "Content-Disposition":
      'attachment; filename="FSRP-Staff-OS.cmd"',
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });

  res.end(lines.join("\r\n") + "\r\n");

  return true;
};
