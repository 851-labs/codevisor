Unicode true
RequestExecutionLevel user
Name "Codevisor"
OutFile "${OUT}\CodevisorSetup.exe"
!define ICON "${__FILEDIR__}\..\..\..\..\apps\client\installed\windows\Codevisor.ico"
Icon "${ICON}"
UninstallIcon "${ICON}"
BrandingText " "
; The app opens by itself once the window of the setup is gone.
AutoCloseWindow true
VIProductVersion "${NUMBERS}"
VIAddVersionKey "FileDescription" "Codevisor Setup"
VIAddVersionKey "ProductName" "Codevisor"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" ""
!ifdef CERT
!uninstfinalize 'powershell.exe -NoProfile -NonInteractive -File "${__FILEDIR__}\sign.ps1" -File "%1" -CertificateThumbprint "${CERT}" -TimestampUrl "${TIMESTAMP}"' = 0
!endif
!ifdef TRIAL
SetCompressor zlib
!else
SetCompressor /SOLID lzma
!endif
!include LogicLib.nsh
!include x64.nsh
!include FileFunc.nsh
Var StartAtLogin
Var IsInstalled

!ifdef TRIAL
!define ROOT "${OUT}\Programs\Codevisor"
!define START "${OUT}\Codevisor.lnk"
!define KEY "Software\CodevisorTrial-${TRIAL}"
!else
!define ROOT "$LOCALAPPDATA\Programs\Codevisor"
!define START "$SMPROGRAMS\Codevisor.lnk"
!define KEY "Software"
!endif
!define VERSIONFOLDER "$INSTDIR\versions\windows-${BUILD}"
!define STILLOPEN 4
!define URL "${KEY}\Classes\codevisor"
!define ARP "${KEY}\Microsoft\Windows\CurrentVersion\Uninstall\Codevisor.Desktop"
!define RUNKEY "${KEY}\Microsoft\Windows\CurrentVersion\Run"
!define APPROVED "${KEY}\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
!define LAUNCH '"$INSTDIR\Codevisor.exe"'
!define COMMAND '"$INSTDIR\Codevisor.exe" --url "%1"'

; A program that is just ending holds its files for a moment longer, above all Chromium with its many parts.
!define LOCKED_TRIES 40
!define LOCKED_PAUSE_MS 250
!macro RemoveFolder FOLDER
  StrCpy $2 0
  ${Do}
    RMDir /r "${FOLDER}"
    ${IfNot} ${FileExists} "${FOLDER}\*.*"
      ${ExitDo}
    ${EndIf}
    Sleep ${LOCKED_PAUSE_MS}
    IntOp $2 $2 + 1
  ${LoopUntil} $2 >= ${LOCKED_TRIES}
!macroend

Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Function .onInit
  SetRegView 64
  StrCpy $INSTDIR "${ROOT}"
!if "${ARCH}" == "arm64"
  ${IfNot} ${IsNativeARM64}
!else
  ${IfNot} ${IsNativeAMD64}
!endif
    MessageBox MB_OK "Download the Codevisor installer for this processor." /SD IDOK
    Abort
  ${EndIf}
  ReadRegStr $0 HKCU "${ARP}" "UninstallString"
  ${If} $0 == '"$INSTDIR\Uninstall.exe"'
  ${AndIf} ${FileExists} "$INSTDIR\versions\*.*"
    StrCpy $IsInstalled 1
    Goto ready
  ${EndIf}
  StrCmp $0 "" 0 conflict
  ${GetParameters} $0
  ${GetOptions} $0 "/STARTATLOGIN" $1
  IfErrors skipLogin
  ReadRegStr $0 HKCU "${RUNKEY}" "Codevisor"
  IfErrors +2
  Goto conflict
  StrCpy $StartAtLogin 1
skipLogin:
  ClearErrors
  IfFileExists "$INSTDIR\*.*" conflict
  IfFileExists "${START}" conflict
  System::Call 'advapi32::RegOpenKeyExW(p 0x80000001, w "${URL}", i 0, i 0x20119, *p.r0) i.r1'
  StrCmp $1 2 ready
  System::Call 'advapi32::RegCloseKey(p r0)'
conflict:
  MessageBox MB_OK "Codevisor already has an installation or link association. Remove it before installing." /SD IDOK
  Abort
ready:
FunctionEnd

Section
!ifdef TRIAL
  CreateDirectory "${OUT}\Programs"
!else
  CreateDirectory "$LOCALAPPDATA\Programs"
!endif
  ${If} $IsInstalled == 1
    ${If} ${FileExists} "${VERSIONFOLDER}\*.*"
      ExecWait '"$INSTDIR\Codevisor.exe" --end' $0
      ${If} $0 == ${STILLOPEN}
        MessageBox MB_OK "Quit Codevisor and run its installer again." /SD IDOK
        Abort
      ${EndIf}
      !insertmacro RemoveFolder "${VERSIONFOLDER}"
    ${EndIf}
  ${Else}
    System::Call 'kernel32::CreateDirectoryW(w "$INSTDIR", p 0) i.r0'
    StrCmp $0 0 0 +2
    Abort
  ${EndIf}
  ClearErrors
  SetOutPath "${VERSIONFOLDER}"
  File /r "${OUT}\payload\*"
  IfErrors failed
  SetOutPath "$INSTDIR"
  File "${OUT}\Codevisor.exe"
  File /oname=windows-build.new "${OUT}\windows-build"
  IfErrors failed
  System::Call 'kernel32::MoveFileExW(w "$INSTDIR\windows-build.new", w "$INSTDIR\windows-build", i 1) i.r0'
  StrCmp $0 0 failed
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  IfErrors failed
  ExecWait '"$INSTDIR\Codevisor.exe" --shortcut "${START}"' $0
  IfErrors failed
  StrCmp $0 0 +2
  Goto failed
  WriteRegStr HKCU "${ARP}" "DisplayName" "Codevisor"
  WriteRegStr HKCU "${ARP}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${ARP}" "DisplayIcon" "$INSTDIR\Codevisor.exe"
  WriteRegStr HKCU "${ARP}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${URL}" "" "URL:Codevisor"
  WriteRegStr HKCU "${URL}" "URL Protocol" ""
  WriteRegStr HKCU "${URL}\shell\open\command" "" '${COMMAND}'
  IfErrors failed
  ${If} $StartAtLogin == 1
    WriteRegStr HKCU "${RUNKEY}" "Codevisor" '${LAUNCH}'
    IfErrors failed
  ${EndIf}
  Goto done
failed:
  ${If} $IsInstalled == 1
    SetOutPath "$TEMP"
    RMDir /r "${VERSIONFOLDER}"
    Delete "$INSTDIR\windows-build.new"
    Abort
  ${EndIf}
  DeleteRegKey HKCU "${ARP}"
  DeleteRegKey HKCU "${URL}"
  Delete "${START}"
  SetOutPath "$TEMP"
  RMDir /r "$INSTDIR\versions"
  Delete "$INSTDIR\Codevisor.exe"
  Delete "$INSTDIR\windows-build*"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Abort
done:
SectionEnd

Function .onInstSuccess
  IfSilent +2
  Exec '"$INSTDIR\Codevisor.exe"'
FunctionEnd

Section "Uninstall"
  SetRegView 64
  SetAutoClose false
  StrCmp $INSTDIR "${ROOT}" +2
  Abort
  ReadRegStr $0 HKCU "${ARP}" "UninstallString"
  StrCmp $0 '"$INSTDIR\Uninstall.exe"' +2
  Abort
  ExecWait '"$INSTDIR\Codevisor.exe" --end' $0
  ${If} $0 == ${STILLOPEN}
    MessageBox MB_OK "Quit Codevisor before removing it." /SD IDOK
    Abort
  ${EndIf}
  SetOutPath "$TEMP"
  !insertmacro RemoveFolder "$INSTDIR\versions"
  IfFileExists "$INSTDIR\versions\*.*" locked
  RMDir /r "$INSTDIR\fetch"
  Delete "$INSTDIR\windows-build"
  ReadRegStr $0 HKCU "${RUNKEY}" "Codevisor"
  ${If} $0 == '${LAUNCH}'
    DeleteRegValue HKCU "${RUNKEY}" "Codevisor"
    DeleteRegValue HKCU "${APPROVED}" "Codevisor"
  ${EndIf}
  Delete "$INSTDIR\Codevisor.exe"
  Delete "${START}"
  ReadRegStr $0 HKCU "${URL}\shell\open\command" ""
  ${If} $0 == '${COMMAND}'
    DeleteRegKey HKCU "${URL}"
  ${EndIf}
  DeleteRegKey HKCU "${ARP}"
!ifdef TRIAL
  DeleteRegKey HKCU "${KEY}"
!endif
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Goto done
locked:
  MessageBox MB_OK "Some program files are in use. Close Codevisor and retry." /SD IDOK
  Abort
done:
SectionEnd
