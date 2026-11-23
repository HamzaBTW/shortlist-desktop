; Removes the browser button's entries when Shortlist is uninstalled (they are only there if the person turned on
; "Open Shortlist from the browser button"). Current user only. The names match src/shared/native-host.ts;
; a test checks they do.
!macro customUnInstall
  DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\io.github.hamzabtw.shortlist"
  DeleteRegKey HKCU "Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\io.github.hamzabtw.shortlist"
!macroend
