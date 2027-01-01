Unicode true
RequestExecutionLevel user
Name "Codevisor"
OutFile "${OUT}\CodevisorSetup.exe"
!define ICON "${__FILEDIR__}\..\..\..\..\apps\client\installed\windows\Codevisor.ico"
Icon "${ICON}"
UninstallIcon "${ICON}"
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

!ifdef TRIAL
!define ROOT "${OUT}\Programs\Codevisor"
!define START "${OUT}\Codevisor.lnk"
!define KEY "Software\CodevisorTrial-${TRIAL}"
!else
!define ROOT "$LOCALAPPDATA\Programs\Codevisor"
!define START "$SMPROGRAMS\Codevisor.lnk"
!define KEY "Software"
!endif
!define URL "${KEY}\Classes\codevisor"
!define ARP "${KEY}\Microsoft\Windows\CurrentVersion\Uninstall\Codevisor.Desktop"
!define RUNKEY "${KEY}\Microsoft\Windows\CurrentVersion\Run"
!define LAUNCH '"$INSTDIR\Codevisor.exe"'
!define COMMAND '"$INSTDIR\Codevisor.exe" --url "%1"'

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
  System::Call 'kernel32::CreateDirectoryW(w "$INSTDIR", p 0) i.r0'
  StrCmp $0 0 0 +2
  Abort
  SetOutPath "$INSTDIR\versions\windows-${BUILD}"
  File /r "${OUT}\payload\*"
  SetOutPath "$INSTDIR"
  File "${OUT}\Codevisor.exe"
  File /oname=windows-build.new "${OUT}\windows-build"
  Rename "$INSTDIR\windows-build.new" "$INSTDIR\windows-build"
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

Section "Uninstall"
  SetRegView 64
  StrCmp $INSTDIR "${ROOT}" +2
  Abort
  ReadRegStr $0 HKCU "${ARP}" "UninstallString"
  StrCmp $0 '"$INSTDIR\Uninstall.exe"' +2
  Abort
  System::Call 'kernel32::OpenMutexW(i 0x100000,i 0,w "Local\Codevisor.Desktop.Local") p.r0'
  ${If} $0 != 0
    MessageBox MB_OK "Quit Codevisor before removing it." /SD IDOK
    Abort
  ${EndIf}
  SetOutPath "$TEMP"
  RMDir /r "$INSTDIR\versions"
  IfFileExists "$INSTDIR\versions\*.*" locked
  Delete "$INSTDIR\windows-build"
  ReadRegStr $0 HKCU "${RUNKEY}" "Codevisor"
  ${If} $0 == '${LAUNCH}'
    DeleteRegValue HKCU "${RUNKEY}" "Codevisor"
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
