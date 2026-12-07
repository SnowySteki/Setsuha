Unicode true
ManifestDPIAware true
ManifestDPIAwareness PerMonitorV2

!if "{{compression}}" == "none"
  SetCompress off
!else
  SetCompressor /SOLID "{{compression}}"
!endif

{{#if signed_plugins_path}}
!addplugindir "{{signed_plugins_path}}"
{{/if}}

!include MUI2.nsh
!include FileFunc.nsh
!include x64.nsh
!include WordFunc.nsh
!include "utils.nsh"
!include "FileAssociation.nsh"
!include "Win\COM.nsh"
!include "Win\Propkey.nsh"
!include "Win\RestartManager.nsh"
!include "StrFunc.nsh"
${StrCase}
${StrLoc}

{{#if installer_hooks}}
!include "{{installer_hooks}}"
{{/if}}

!define WEBVIEW2APPGUID "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

!define MANUFACTURER "{{manufacturer}}"
!define PRODUCTNAME "{{product_name}}"
!define VERSION "{{version}}"
!define VERSIONWITHBUILD "{{version_with_build}}"
!define HOMEPAGE "{{homepage}}"
!define INSTALLMODE "{{install_mode}}"
!define LICENSE "{{license}}"
!define INSTALLERICON "{{installer_icon}}"
!define SIDEBARIMAGE "{{sidebar_image}}"
!define HEADERIMAGE "{{header_image}}"
!define UNINSTALLERICON "{{uninstaller_icon}}"
!define UNINSTALLERHEADERIMAGE "{{uninstaller_header_image}}"
!define MAINBINARYNAME "{{main_binary_name}}"
!define MAINBINARYSRCPATH "{{main_binary_path}}"
!define BUNDLEID "{{bundle_id}}"
!define COPYRIGHT "{{copyright}}"
!define OUTFILE "{{out_file}}"
!define ARCH "{{arch}}"
!define ADDITIONALPLUGINSPATH "{{additional_plugins_path}}"
!define ALLOWDOWNGRADES "{{allow_downgrades}}"
!define DISPLAYLANGUAGESELECTOR "{{display_language_selector}}"
!define INSTALLWEBVIEW2MODE "{{install_webview2_mode}}"
!define WEBVIEW2INSTALLERARGS "{{webview2_installer_args}}"
!define WEBVIEW2BOOTSTRAPPERPATH "{{webview2_bootstrapper_path}}"
!define WEBVIEW2INSTALLERPATH "{{webview2_installer_path}}"
!define MINIMUMWEBVIEW2VERSION "{{minimum_webview2_version}}"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCTNAME}"
!define MANUKEY "Software\${MANUFACTURER}"
!define MANUPRODUCTKEY "${MANUKEY}\${PRODUCTNAME}"
!define CAPABILITIESKEY "${MANUPRODUCTKEY}\Capabilities"
!define UNINSTALLERSIGNCOMMAND "{{uninstaller_sign_cmd}}"
!define ESTIMATEDSIZE "{{estimated_size}}"

!define /ifndef BS_3STATE 0x00000005
!define /ifndef BST_UNCHECKED 0x0000
!define /ifndef BST_CHECKED 0x0001
!define /ifndef BST_INDETERMINATE 0x0002
!define /ifndef PBM_SETPOS 0x0402

Var PassiveMode
Var UpdateMode
Var NoShortcutMode
Var OldMainBinaryName

; Setup options (all enabled by default)
Var OptStartMenu
Var OptDesktop
Var OptAssocEpub
Var OptAssocPdf
Var OptAssocCbz
Var AssocExpanded

; Setup screen controls
Var CtlStartMenu
Var CtlDesktop
Var CtlAssocMaster
Var CtlAssocToggle
Var CtlAssocEpub
Var CtlAssocPdf
Var CtlAssocCbz
Var CtlLicenseLink

; Auto-launch finish screen state
Var CtlCountdownLabel
Var CountdownSec

Name "${PRODUCTNAME}"
BrandingText "${COPYRIGHT}"
OutFile "${OUTFILE}"

InstallDir "$LOCALAPPDATA\${PRODUCTNAME}"
ShowInstDetails show
AutoCloseWindow true

VIProductVersion "${VERSIONWITHBUILD}"
VIAddVersionKey "ProductName" "${PRODUCTNAME}"
VIAddVersionKey "FileDescription" "${PRODUCTNAME}"
VIAddVersionKey "LegalCopyright" "${COPYRIGHT}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"

!addplugindir "${ADDITIONALPLUGINSPATH}"

!if "${UNINSTALLERSIGNCOMMAND}" != ""
  !uninstfinalize '${UNINSTALLERSIGNCOMMAND}'
!endif

!if "${INSTALLMODE}" == "perMachine"
  RequestExecutionLevel admin
!else
  RequestExecutionLevel user
!endif

!if "${INSTALLERICON}" != ""
  !define MUI_ICON "${INSTALLERICON}"
!endif

!if "${SIDEBARIMAGE}" != ""
  !define MUI_WELCOMEFINISHPAGE_BITMAP "${SIDEBARIMAGE}"
!endif

!if "${HEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE
  !define MUI_HEADERIMAGE_BITMAP "${HEADERIMAGE}"
!else if "${UNINSTALLERHEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE
!endif

!if "${UNINSTALLERHEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE_UNBITMAP "${UNINSTALLERHEADERIMAGE}"
!endif

!if "${UNINSTALLERICON}" != ""
  !define MUI_UNICON "${UNINSTALLERICON}"
!endif

!define MUI_LANGDLL_REGISTRY_ROOT "HKCU"
!define MUI_LANGDLL_REGISTRY_KEY "${MANUPRODUCTKEY}"
!define MUI_LANGDLL_REGISTRY_VALUENAME "Installer Language"

; 1. Single custom setup screen (shortcuts, expandable file associations, license note + link)
Page custom PageSetup PageSetupLeave

; 2. Installation progress screen
!insertmacro MUI_PAGE_INSTFILES

; 3. Completion screen with 10-second auto-launch countdown (closing cancels launch)
Page custom PageAutoLaunch PageAutoLaunchLeave

; Uninstaller Pages
Var DeleteAppDataCheckbox
Var DeleteAppDataCheckboxState
!define /ifndef WS_EX_LAYOUTRTL 0x00400000
!define MUI_PAGE_CUSTOMFUNCTION_SHOW un.ConfirmShow
Function un.ConfirmShow
  FindWindow $1 "#32770" "" $HWNDPARENT
  System::Call "user32::GetDpiForWindow(p r1) i .r2"
  ${If} $(^RTL) = 1
    StrCpy $3 "${__NSD_CheckBox_EXSTYLE} | ${WS_EX_LAYOUTRTL}"
    IntOp $4 50 * $2
  ${Else}
    StrCpy $3 "${__NSD_CheckBox_EXSTYLE}"
    IntOp $4 0 * $2
  ${EndIf}
  IntOp $5 100 * $2
  IntOp $6 400 * $2
  IntOp $7 25 * $2
  IntOp $4 $4 / 96
  IntOp $5 $5 / 96
  IntOp $6 $6 / 96
  IntOp $7 $7 / 96
  System::Call 'user32::CreateWindowEx(i r3, w "${__NSD_CheckBox_CLASS}", w "$(deleteAppData)", i ${__NSD_CheckBox_STYLE}, i r4, i r5, i r6, i r7, p r1, i0, i0, i0) i .s'
  Pop $DeleteAppDataCheckbox
  SendMessage $HWNDPARENT ${WM_GETFONT} 0 0 $1
  SendMessage $DeleteAppDataCheckbox ${WM_SETFONT} $1 1
FunctionEnd
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE un.ConfirmLeave
Function un.ConfirmLeave
  SendMessage $DeleteAppDataCheckbox ${BM_GETCHECK} 0 0 $DeleteAppDataCheckboxState
FunctionEnd
!define MUI_PAGE_CUSTOMFUNCTION_PRE un.SkipIfPassive
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

{{#each languages}}
!insertmacro MUI_LANGUAGE "{{this}}"
LangString choowHowToInstall 0 ""
{{/each}}
!insertmacro MUI_RESERVEFILE_LANGDLL
{{#each language_files}}
  !include "{{this}}"
{{/each}}

!if "${LICENSE}" != ""
  ReserveFile "${LICENSE}"
!endif

; --- Custom Page 1: Single Setup Options Screen ---
Function PageSetup
  ${If} $PassiveMode = 1
    Abort
  ${EndIf}

  !insertmacro MUI_HEADER_TEXT "Install ${PRODUCTNAME} ${VERSION}" "Choose your shortcuts and Windows file associations."

  GetDlgItem $0 $HWNDPARENT 3 ; Back button
  ShowWindow $0 ${SW_HIDE}
  GetDlgItem $0 $HWNDPARENT 1 ; Next -> Install button
  SendMessage $0 ${WM_SETTEXT} 0 "STR:Install"

  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  ${IfThen} $(^RTL) = 1 ${|} nsDialogs::SetRTL $(^RTL) ${|}

  ${NSD_CreateLabel} 0 2u 100% 12u "Choose installation options for ${PRODUCTNAME}:"
  Pop $0

  ${NSD_CreateCheckbox} 0 18u 280u 12u "Create Start Menu shortcut"
  Pop $CtlStartMenu
  ${IfThen} $OptStartMenu = 1 ${|} ${NSD_Check} $CtlStartMenu ${|}

  ${NSD_CreateCheckbox} 0 34u 280u 12u "Create Desktop shortcut"
  Pop $CtlDesktop
  ${IfThen} $OptDesktop = 1 ${|} ${NSD_Check} $CtlDesktop ${|}

  ; 3-state parent checkbox for Windows file associations (checked / indeterminate / unchecked)
  nsDialogs::CreateControl ${__NSD_CheckBox_CLASS} ${DEFAULT_STYLES}|${WS_TABSTOP}|${BS_3STATE} ${__NSD_CheckBox_EXSTYLE} 0 50u 178u 12u "Register Windows file associations"
  Pop $CtlAssocMaster
  ${NSD_OnClick} $CtlAssocMaster OnAssocMasterClick

  ${NSD_CreateLink} 182u 50u 110u 12u "Select file types >"
  Pop $CtlAssocToggle
  ${NSD_OnClick} $CtlAssocToggle OnAssocToggleClick

  ${NSD_CreateCheckbox} 16u 65u 260u 11u ".epub - EPUB eBooks"
  Pop $CtlAssocEpub
  ${IfThen} $OptAssocEpub = 1 ${|} ${NSD_Check} $CtlAssocEpub ${|}
  ${NSD_OnClick} $CtlAssocEpub OnAssocChildClick

  ${NSD_CreateCheckbox} 16u 78u 260u 11u ".pdf - PDF Documents"
  Pop $CtlAssocPdf
  ${IfThen} $OptAssocPdf = 1 ${|} ${NSD_Check} $CtlAssocPdf ${|}
  ${NSD_OnClick} $CtlAssocPdf OnAssocChildClick

  ${NSD_CreateCheckbox} 16u 91u 260u 11u ".cbz - CBZ Comic Archives"
  Pop $CtlAssocCbz
  ${IfThen} $OptAssocCbz = 1 ${|} ${NSD_Check} $CtlAssocCbz ${|}
  ${NSD_OnClick} $CtlAssocCbz OnAssocChildClick

  Call SyncAssocMasterState
  Call SyncAssocExpandedVisibility

  ${NSD_CreateLabel} 0 110u 100% 11u "By clicking Install, you agree to the AGPL-3.0 license."
  Pop $0

  ${NSD_CreateLink} 0 123u 180u 11u "Read the AGPL-3.0 license"
  Pop $CtlLicenseLink
  ${NSD_OnClick} $CtlLicenseLink OnReadLicenseClick

  nsDialogs::Show
FunctionEnd

Function SyncAssocMasterState
  IntOp $0 $OptAssocEpub + $OptAssocPdf
  IntOp $0 $0 + $OptAssocCbz
  ${If} $0 = 3
    SendMessage $CtlAssocMaster ${BM_SETCHECK} ${BST_CHECKED} 0
  ${ElseIf} $0 = 0
    SendMessage $CtlAssocMaster ${BM_SETCHECK} ${BST_UNCHECKED} 0
  ${Else}
    SendMessage $CtlAssocMaster ${BM_SETCHECK} ${BST_INDETERMINATE} 0
  ${EndIf}
FunctionEnd

Function SyncAssocExpandedVisibility
  ${If} $AssocExpanded = 1
    ShowWindow $CtlAssocEpub ${SW_SHOW}
    ShowWindow $CtlAssocPdf ${SW_SHOW}
    ShowWindow $CtlAssocCbz ${SW_SHOW}
    SendMessage $CtlAssocToggle ${WM_SETTEXT} 0 "STR:Hide file types v"
  ${Else}
    ShowWindow $CtlAssocEpub ${SW_HIDE}
    ShowWindow $CtlAssocPdf ${SW_HIDE}
    ShowWindow $CtlAssocCbz ${SW_HIDE}
    SendMessage $CtlAssocToggle ${WM_SETTEXT} 0 "STR:Select file types >"
  ${EndIf}
FunctionEnd

Function OnAssocToggleClick
  Pop $0
  ${If} $AssocExpanded = 1
    StrCpy $AssocExpanded 0
  ${Else}
    StrCpy $AssocExpanded 1
  ${EndIf}
  Call SyncAssocExpandedVisibility
FunctionEnd

Function OnAssocMasterClick
  Pop $0
  SendMessage $CtlAssocMaster ${BM_GETCHECK} 0 0 $1
  ${If} $1 = ${BST_CHECKED}
    StrCpy $OptAssocEpub 0
    StrCpy $OptAssocPdf 0
    StrCpy $OptAssocCbz 0
    SendMessage $CtlAssocEpub ${BM_SETCHECK} ${BST_UNCHECKED} 0
    SendMessage $CtlAssocPdf ${BM_SETCHECK} ${BST_UNCHECKED} 0
    SendMessage $CtlAssocCbz ${BM_SETCHECK} ${BST_UNCHECKED} 0
  ${Else}
    StrCpy $OptAssocEpub 1
    StrCpy $OptAssocPdf 1
    StrCpy $OptAssocCbz 1
    SendMessage $CtlAssocEpub ${BM_SETCHECK} ${BST_CHECKED} 0
    SendMessage $CtlAssocPdf ${BM_SETCHECK} ${BST_CHECKED} 0
    SendMessage $CtlAssocCbz ${BM_SETCHECK} ${BST_CHECKED} 0
  ${EndIf}
  Call SyncAssocMasterState
FunctionEnd

Function OnAssocChildClick
  Pop $0
  ${NSD_GetState} $CtlAssocEpub $OptAssocEpub
  ${NSD_GetState} $CtlAssocPdf $OptAssocPdf
  ${NSD_GetState} $CtlAssocCbz $OptAssocCbz
  Call SyncAssocMasterState
FunctionEnd

Function OnReadLicenseClick
  Pop $0
  !if "${LICENSE}" != ""
    InitPluginsDir
    File "/oname=$PLUGINSDIR\Setsuha-License.txt" "${LICENSE}"
    ClearErrors
    ExecShell "open" "$PLUGINSDIR\Setsuha-License.txt"
    ${If} ${Errors}
      Exec 'notepad.exe "$PLUGINSDIR\Setsuha-License.txt"'
    ${EndIf}
  !endif
FunctionEnd

Function PageSetupLeave
  ${NSD_GetState} $CtlStartMenu $OptStartMenu
  ${NSD_GetState} $CtlDesktop $OptDesktop
  ${NSD_GetState} $CtlAssocEpub $OptAssocEpub
  ${NSD_GetState} $CtlAssocPdf $OptAssocPdf
  ${NSD_GetState} $CtlAssocCbz $OptAssocCbz
FunctionEnd

; --- Custom Page 3: 10-Second Auto-Launch Completion Screen ---
Function PageAutoLaunch
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    Abort
  ${EndIf}

  !insertmacro MUI_HEADER_TEXT "Installation Complete" "${PRODUCTNAME} ${VERSION} is ready."

  GetDlgItem $0 $HWNDPARENT 3 ; Back button
  ShowWindow $0 ${SW_HIDE}
  GetDlgItem $0 $HWNDPARENT 1 ; Next -> Open Setsuha button
  SendMessage $0 ${WM_SETTEXT} 0 "STR:Open ${PRODUCTNAME}"
  GetDlgItem $0 $HWNDPARENT 2 ; Cancel -> Close button
  EnableWindow $0 1
  SendMessage $0 ${WM_SETTEXT} 0 "STR:Close"

  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  ${IfThen} $(^RTL) = 1 ${|} nsDialogs::SetRTL $(^RTL) ${|}

  ${NSD_CreateLabel} 0 8u 100% 14u "${PRODUCTNAME} ${VERSION} has been installed."
  Pop $0

  nsDialogs::CreateControl "msctls_progress32" ${DEFAULT_STYLES} 0 0 28u 100% 12u ""
  Pop $0
  SendMessage $0 ${PBM_SETPOS} 100 0

  StrCpy $CountdownSec 10
  ${NSD_CreateLabel} 0 50u 100% 14u "Opening ${PRODUCTNAME} in 10 seconds..."
  Pop $CtlCountdownLabel

  ${NSD_CreateLabel} 0 68u 100% 16u "Click Close or the X button if you do not want to open ${PRODUCTNAME} now."
  Pop $0

  ${NSD_CreateTimer} OnAutoLaunchTick 1000
  nsDialogs::Show
FunctionEnd

Function OnAutoLaunchTick
  IntOp $CountdownSec $CountdownSec - 1
  ${If} $CountdownSec <= 0
    ${NSD_KillTimer} OnAutoLaunchTick
    GetDlgItem $0 $HWNDPARENT 1
    SendMessage $HWNDPARENT ${WM_COMMAND} 1 $0
  ${ElseIf} $CountdownSec = 1
    SendMessage $CtlCountdownLabel ${WM_SETTEXT} 0 "STR:Opening ${PRODUCTNAME} in 1 second..."
  ${Else}
    SendMessage $CtlCountdownLabel ${WM_SETTEXT} 0 "STR:Opening ${PRODUCTNAME} in $CountdownSec seconds..."
  ${EndIf}
FunctionEnd

Function PageAutoLaunchLeave
  ${NSD_KillTimer} OnAutoLaunchTick
  nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" ""
FunctionEnd

Function .onInit
  StrCpy $OptStartMenu 1
  StrCpy $OptDesktop 1
  StrCpy $OptAssocEpub 1
  StrCpy $OptAssocPdf 1
  StrCpy $OptAssocCbz 1
  StrCpy $AssocExpanded 0

  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/NS" $NoShortcutMode
  ${IfNot} ${Errors}
    StrCpy $NoShortcutMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}

  !if "${DISPLAYLANGUAGESELECTOR}" == "true"
    !insertmacro MUI_LANGDLL_DISPLAY
  !endif

  !insertmacro SetContext

  Call RestorePreviousInstallLocation

  !if "${ALLOWDOWNGRADES}" == "false"
  ${If} ${Silent}
  ${OrIf} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    ReadRegStr $R0 SHCTX "${UNINSTKEY}" "DisplayVersion"
    nsis_tauri_utils::SemverCompare "${VERSION}" $R0
    Pop $R0
    ${If} $R0 = -1
      ${If} ${Silent}
        System::Call 'kernel32::AttachConsole(i -1)i.r0'
        ${If} $0 <> 0
          System::Call 'kernel32::GetStdHandle(i -11)i.r0'
          System::call 'kernel32::SetConsoleTextAttribute(i r0, i 0x0004)'
          FileWrite $0 "$(silentDowngrades)"
        ${EndIf}
      ${Else}
        MessageBox MB_ICONSTOP "$(silentDowngrades)"
      ${EndIf}
      Abort
    ${EndIf}
  ${EndIf}
  !endif
FunctionEnd

Section WebView2
  ${If} ${RunningX64}
    ReadRegStr $4 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${Else}
    ReadRegStr $4 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${EndIf}
  ${If} $4 == ""
    ReadRegStr $4 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${EndIf}

  ${If} $4 == ""
    ${If} $UpdateMode <> 1
      !if "${INSTALLWEBVIEW2MODE}" == "downloadBootstrapper"
        Delete "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        DetailPrint "$(webview2Downloading)"
        NSISdl::download "https://go.microsoft.com/fwlink/p/?LinkId=2124703" "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        Pop $0
        ${If} $0 == "success"
          DetailPrint "$(webview2DownloadSuccess)"
        ${Else}
          DetailPrint "$(webview2DownloadError)"
          Abort "$(webview2AbortError)"
        ${EndIf}
        StrCpy $6 "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        Goto install_webview2
      !endif

      !if "${INSTALLWEBVIEW2MODE}" == "embedBootstrapper"
        Delete "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        File "/oname=$TEMP\MicrosoftEdgeWebview2Setup.exe" "${WEBVIEW2BOOTSTRAPPERPATH}"
        DetailPrint "$(installingWebview2)"
        StrCpy $6 "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        Goto install_webview2
      !endif

      !if "${INSTALLWEBVIEW2MODE}" == "offlineInstaller"
        Delete "$TEMP\MicrosoftEdgeWebView2RuntimeInstaller.exe"
        File "/oname=$TEMP\MicrosoftEdgeWebView2RuntimeInstaller.exe" "${WEBVIEW2INSTALLERPATH}"
        DetailPrint "$(installingWebview2)"
        StrCpy $6 "$TEMP\MicrosoftEdgeWebView2RuntimeInstaller.exe"
        Goto install_webview2
      !endif

      Goto webview2_done

      install_webview2:
        DetailPrint "$(installingWebview2)"
        ExecWait "$6 ${WEBVIEW2INSTALLERARGS} /install" $1
        ${If} $1 = 0
          DetailPrint "$(webview2InstallSuccess)"
        ${Else}
          DetailPrint "$(webview2InstallError)"
          Abort "$(webview2AbortError)"
        ${EndIf}
      webview2_done:
    ${EndIf}
  ${Else}
    !if "${MINIMUMWEBVIEW2VERSION}" != ""
      ${VersionCompare} "${MINIMUMWEBVIEW2VERSION}" "$4" $R0
      ${If} $R0 = 1
        update_webview:
          DetailPrint "$(installingWebview2)"
          ${If} ${RunningX64}
            ReadRegStr $R1 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate" "path"
          ${Else}
            ReadRegStr $R1 HKLM "SOFTWARE\Microsoft\EdgeUpdate" "path"
          ${EndIf}
          ${If} $R1 == ""
            ReadRegStr $R1 HKCU "SOFTWARE\Microsoft\EdgeUpdate" "path"
          ${EndIf}
          ${If} $R1 != ""
            ExecWait `"$R1" /install appguid=${WEBVIEW2APPGUID}&needsadmin=true` $1
            ${If} $1 = 0
              DetailPrint "$(webview2InstallSuccess)"
            ${Else}
              MessageBox MB_ICONEXCLAMATION|MB_ABORTRETRYIGNORE "$(webview2InstallError)" IDIGNORE ignore IDRETRY update_webview
              Quit
              ignore:
            ${EndIf}
          ${EndIf}
      ${EndIf}
    !endif
  ${EndIf}
SectionEnd

!macro RegisterSetsuhaExt EXT PROGID DESC
  !insertmacro APP_ASSOCIATE "${EXT}" "${PROGID}" "${DESC}" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0" "Open with ${PRODUCTNAME}" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  WriteRegNone SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "${PROGID}"
  WriteRegStr SHCTX "${CAPABILITIESKEY}\FileAssociations" ".${EXT}" "${PROGID}"
!macroend

!macro UnregisterSetsuhaExt EXT PROGID
  ReadRegStr $R0 SHCTX "Software\Classes\.${EXT}" ""
  ${If} $R0 == "${PROGID}"
    !insertmacro APP_UNASSOCIATE "${EXT}" "${PROGID}"
    ReadRegStr $R0 SHCTX "Software\Classes\.${EXT}" ""
    ${If} $R0 == ""
      DeleteRegValue SHCTX "Software\Classes\.${EXT}" ""
    ${EndIf}
  ${Else}
    DeleteRegKey SHCTX "Software\Classes\${PROGID}"
  ${EndIf}
  DeleteRegValue SHCTX "Software\Classes\.${EXT}" "${PROGID}_backup"
  DeleteRegValue SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "${PROGID}"
  DeleteRegKey /ifempty SHCTX "Software\Classes\.${EXT}\OpenWithProgids"
  DeleteRegKey /ifempty SHCTX "Software\Classes\.${EXT}"
!macroend

Section Install
  SetOutPath $INSTDIR

  !ifmacrodef NSIS_HOOK_PREINSTALL
    !insertmacro NSIS_HOOK_PREINSTALL
  !endif

  DetailPrint "Checking if ${PRODUCTNAME} is currently running..."
  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"

  DetailPrint "Installing ${PRODUCTNAME} program files..."
  File "${MAINBINARYSRCPATH}"

  {{#each resources_dirs}}
    CreateDirectory "$INSTDIR\\{{this}}"
  {{/each}}
  {{#each resources}}
    File /a "/oname={{this.[1]}}" "{{no-escape @key}}"
  {{/each}}

  {{#each binaries}}
    File /a "/oname={{this}}" "{{no-escape @key}}"
  {{/each}}

  DetailPrint "Writing uninstaller and application metadata..."
  WriteUninstaller "$INSTDIR\uninstall.exe"
  WriteRegStr SHCTX "${MANUPRODUCTKEY}" "" $INSTDIR

  ReadRegStr $OldMainBinaryName SHCTX "${UNINSTKEY}" "MainBinaryName"
  ${If} $OldMainBinaryName != ""
  ${AndIf} $OldMainBinaryName != "${MAINBINARYNAME}.exe"
    Delete "$INSTDIR\$OldMainBinaryName"
  ${EndIf}
  WriteRegStr SHCTX "${UNINSTKEY}" "MainBinaryName" "${MAINBINARYNAME}.exe"

  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayIcon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr SHCTX "${UNINSTKEY}" "Publisher" "${MANUFACTURER}"
  WriteRegStr SHCTX "${UNINSTKEY}" "InstallLocation" "$\"$INSTDIR$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\""
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoModify" "1"
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoRepair" "1"

  ${GetSize} "$INSTDIR" "/M=uninstall.exe /S=0K /G=0" $0 $1 $2
  IntOp $0 $0 + ${ESTIMATEDSIZE}
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD SHCTX "${UNINSTKEY}" "EstimatedSize" "$0"

  !if "${HOMEPAGE}" != ""
    WriteRegStr SHCTX "${UNINSTKEY}" "URLInfoAbout" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "URLUpdateInfo" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "HelpLink" "${HOMEPAGE}"
  !endif

  ${If} $OptStartMenu = 1
  ${AndIf} $NoShortcutMode <> 1
    DetailPrint "Creating Start Menu shortcut..."
    Call CreateOrUpdateStartMenuShortcut
  ${EndIf}

  ${If} $OptDesktop = 1
  ${AndIf} $NoShortcutMode <> 1
    DetailPrint "Creating Desktop shortcut..."
    Call CreateOrUpdateDesktopShortcut
  ${EndIf}

  StrCpy $R9 0
  ${If} $OptAssocEpub = 1
    DetailPrint "Registering .epub file association..."
    !insertmacro RegisterSetsuhaExt "epub" "Setsuha.epub" "EPUB eBook"
    StrCpy $R9 1
  ${EndIf}
  ${If} $OptAssocPdf = 1
    DetailPrint "Registering .pdf file association..."
    !insertmacro RegisterSetsuhaExt "pdf" "Setsuha.pdf" "PDF Document"
    StrCpy $R9 1
  ${EndIf}
  ${If} $OptAssocCbz = 1
    DetailPrint "Registering .cbz file association..."
    !insertmacro RegisterSetsuhaExt "cbz" "Setsuha.cbz" "CBZ Comic Archive"
    StrCpy $R9 1
  ${EndIf}
  ${If} $R9 = 1
    WriteRegStr SHCTX "${CAPABILITIESKEY}" "ApplicationName" "${PRODUCTNAME}"
    WriteRegStr SHCTX "${CAPABILITIESKEY}" "ApplicationDescription" "A fast, lightweight reader for EPUB, PDF, and CBZ files."
    WriteRegStr SHCTX "Software\RegisteredApplications" "${PRODUCTNAME}" "${CAPABILITIESKEY}"
    !insertmacro UPDATEFILEASSOC
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTINSTALL
    !insertmacro NSIS_HOOK_POSTINSTALL
  !endif

  DetailPrint "Installation complete."
SectionEnd

Function .onInstSuccess
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    ${GetOptions} $CMDLINE "/R" $R0
    ${IfNot} ${Errors}
      ${GetOptions} $CMDLINE "/ARGS" $R0
      nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" "$R0"
    ${EndIf}
  ${EndIf}
FunctionEnd

Function un.onInit
  !insertmacro SetContext
  !insertmacro MUI_UNGETLANGUAGE

  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}
FunctionEnd

Section Uninstall
  !ifmacrodef NSIS_HOOK_PREUNINSTALL
    !insertmacro NSIS_HOOK_PREUNINSTALL
  !endif

  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"

  Delete "$INSTDIR\${MAINBINARYNAME}.exe"

  {{#each resources}}
    Delete "$INSTDIR\\{{this.[1]}}"
  {{/each}}

  {{#each binaries}}
    Delete "$INSTDIR\\{{this}}"
  {{/each}}

  !insertmacro UnregisterSetsuhaExt "epub" "Setsuha.epub"
  !insertmacro UnregisterSetsuhaExt "pdf" "Setsuha.pdf"
  !insertmacro UnregisterSetsuhaExt "cbz" "Setsuha.cbz"
  DeleteRegValue SHCTX "Software\RegisteredApplications" "${PRODUCTNAME}"
  DeleteRegKey SHCTX "${CAPABILITIESKEY}"
  !insertmacro UPDATEFILEASSOC

  Delete "$INSTDIR\uninstall.exe"
  {{#each resources_ancestors}}
  RMDir /REBOOTOK "$INSTDIR\\{{this}}"
  {{/each}}
  RMDir "$INSTDIR"

  ${If} $UpdateMode <> 1
    !insertmacro DeleteAppUserModelId

    !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk"
      Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    ${EndIf}

    !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$DESKTOP\${PRODUCTNAME}.lnk"
      Delete "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
  ${EndIf}

  DeleteRegKey HKCU "${UNINSTKEY}"

  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
  ${EndIf}

  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    DeleteRegKey SHCTX "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty SHCTX "${MANUKEY}"

    DeleteRegValue HKCU "${MANUPRODUCTKEY}" "Installer Language"
    DeleteRegKey /ifempty HKCU "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty HKCU "${MANUKEY}"

    SetShellVarContext current
    RmDir /r "$APPDATA\${BUNDLEID}"
    RmDir /r "$LOCALAPPDATA\${BUNDLEID}"
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTUNINSTALL
    !insertmacro NSIS_HOOK_POSTUNINSTALL
  !endif

  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    SetAutoClose true
  ${EndIf}
SectionEnd

Function RestorePreviousInstallLocation
  ReadRegStr $4 SHCTX "${MANUPRODUCTKEY}" ""
  StrCmp $4 "" +2 0
    StrCpy $INSTDIR $4
FunctionEnd

Function un.SkipIfPassive
  ${IfThen} $PassiveMode = 1 ${|} Abort ${|}
FunctionEnd

Function CreateOrUpdateStartMenuShortcut
  StrCpy $R0 0
  !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $R0 1
  ${EndIf}
  ${If} $R0 = 1
    Return
  ${EndIf}

  ${If} $UpdateMode = 1
  ${OrIf} $NoShortcutMode = 1
    Return
  ${EndIf}

  CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
FunctionEnd

Function CreateOrUpdateDesktopShortcut
  !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Return
  ${EndIf}

  ${If} $UpdateMode = 1
  ${OrIf} $NoShortcutMode = 1
    Return
  ${EndIf}

  CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
FunctionEnd
