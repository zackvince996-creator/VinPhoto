import argparse
from pathlib import Path

parser = argparse.ArgumentParser(description="Generate the NSIS definition for staged VinPhoto files")
parser.add_argument("app", type=Path)
parser.add_argument("output", type=Path)
args = parser.parse_args()
runtime = args.app.resolve()
output = args.output.resolve()
assets = runtime
if not (runtime / "VinPhoto.exe").is_file() or not (runtime / "runtime/msedgewebview2.exe").is_file():
    parser.error("Staging must include VinPhoto.exe and the Microsoft Fixed Version WebView2 Runtime")
output.mkdir(parents=True, exist_ok=True)
files=sorted((p for p in runtime.rglob('*') if p.is_file() and not p.name.startswith('VinPhoto-QA.')),key=lambda p:p.as_posix())
delete_lines=['  Delete "$INSTDIR\\'+str(p.relative_to(runtime)).replace('/','\\')+'"' for p in files]
directories=sorted((p for p in runtime.rglob('*') if p.is_dir()),key=lambda p:len(p.parts),reverse=True)
remove_lines=['  RMDir "$INSTDIR\\'+str(p.relative_to(runtime)).replace('/','\\')+'"' for p in directories]
script=r'''
Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "x64.nsh"
!include "WinVer.nsh"
Name "VinPhoto"
OutFile "__OUTPUT__\VinPhoto-Setup-1.3.0-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\VinPhoto"
RequestExecutionLevel user
SetCompressor zlib
SetDatablockOptimize on
ShowInstDetails nevershow
ShowUninstDetails nevershow
ManifestDPIAware true
BrandingText "VinPhoto"
Icon "__ICON__"
UninstallIcon "__ICON__"
VIProductVersion "1.3.0.0"
VIAddVersionKey /LANG=2052 "ProductName" "VinPhoto"
VIAddVersionKey /LANG=2052 "FileDescription" "VinPhoto Windows 安装程序"
VIAddVersionKey /LANG=2052 "FileVersion" "1.3.0"
VIAddVersionKey /LANG=2052 "ProductVersion" "1.3.0"
VIAddVersionKey /LANG=2052 "LegalCopyright" "VinPhoto contributors"
!define MUI_ABORTWARNING
!define MUI_ICON "__ICON__"
!define MUI_UNICON "__ICON__"
!define MUI_WELCOMEPAGE_TITLE "安装 VinPhoto"
!define MUI_WELCOMEPAGE_TEXT "将 VinPhoto 安装到这台电脑。$\r$\n$\r$\n集成 VinDenoise、VinTrail、VinHDR，支持本地照片合成与索尼拍摄序列分组。"
!define MUI_DIRECTORYPAGE_TEXT_TOP "选择新的文件夹，或已有的 VinPhoto 安装目录。"
!define MUI_FINISHPAGE_TITLE "VinPhoto 安装完成"
!define MUI_FINISHPAGE_RUN "$INSTDIR\VinPhoto.exe"
!define MUI_FINISHPAGE_RUN_TEXT "打开 VinPhoto"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
Var TestMode

Function .onInit
  SetShellVarContext current
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "此安装包需要 64 位 Windows 10 或更新系统。" /SD IDOK
    Abort
  ${EndIf}
  ${IfNot} ${AtLeastWin10}
    MessageBox MB_OK|MB_ICONSTOP "此安装包需要 Windows 10 或更新系统。" /SD IDOK
    Abort
  ${EndIf}
  StrCpy $TestMode 0
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/TESTMODE" $R1
  ${IfNot} ${Errors}
    StrCpy $TestMode 1
  ${EndIf}
  ${If} $TestMode == 0
    ReadRegStr $R2 HKCU "Software\VinPhoto" "InstallDir"
    ${If} $R2 != ""
      StrCpy $INSTDIR $R2
    ${EndIf}
  ${EndIf}
  System::Call 'kernel32::OpenMutexW(i 0x00100000, i 0, w "Local\VinPhoto.Desktop") p.r0'
  StrCpy $R0 $0
  ${If} $R0 != 0
    System::Call 'kernel32::CloseHandle(p r0)'
  ${EndIf}
  ${If} $R0 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "请先关闭 VinPhoto，再重新运行安装程序。" /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

Function .onVerifyInstDir
  ${GetRoot} "$INSTDIR" $R0
  ${If} $INSTDIR == "$R0\"
    Abort
  ${EndIf}
  ${If} $INSTDIR == $WINDIR
  ${OrIf} $INSTDIR == $SYSDIR
  ${OrIf} $INSTDIR == $PROFILE
  ${OrIf} $INSTDIR == $LOCALAPPDATA
  ${OrIf} $INSTDIR == $PROGRAMFILES
  ${OrIf} $INSTDIR == $PROGRAMFILES64
  ${OrIf} $INSTDIR == $DESKTOP
    Abort
  ${EndIf}
  IfFileExists "$INSTDIR\.vinphoto-install" valid
  FindFirst $R0 $R1 "$INSTDIR\*.*"
  check_next:
    StrCmp $R1 "" empty
    StrCmp $R1 "." next
    StrCmp $R1 ".." next
    FindClose $R0
    Abort
  next:
    FindNext $R0 $R1
    Goto check_next
  empty:
    FindClose $R0
  valid:
FunctionEnd

Section "VinPhoto"
  Call .onVerifyInstDir
  SetOutPath "$INSTDIR"
  File /r /x "VinPhoto-QA.*" "__RUNTIME__\*.*"
  ExecWait '"$INSTDIR\VinPhoto.exe" --prepare-runtime' $R0
  ${If} $R0 != 0
    MessageBox MB_OK|MB_ICONSTOP "无法配置离线运行组件，请选择当前用户有写入权限的文件夹后重试安装。" /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  ${If} $TestMode == 0
    CreateDirectory "$SMPROGRAMS\VinPhoto"
    CreateShortcut "$SMPROGRAMS\VinPhoto\VinPhoto.lnk" "$INSTDIR\VinPhoto.exe" "" "$INSTDIR\VinPhoto.exe"
    CreateShortcut "$SMPROGRAMS\VinPhoto\卸载 VinPhoto.lnk" "$INSTDIR\Uninstall.exe"
    CreateShortcut "$DESKTOP\VinPhoto.lnk" "$INSTDIR\VinPhoto.exe" "" "$INSTDIR\VinPhoto.exe"
    WriteRegStr HKCU "Software\VinPhoto" "InstallDir" "$INSTDIR"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VinPhotoDesktop" "DisplayName" "VinPhoto"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VinPhotoDesktop" "DisplayVersion" "1.3.0"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VinPhotoDesktop" "Publisher" "VinPhoto"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VinPhotoDesktop" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VinPhotoDesktop" "DisplayIcon" "$INSTDIR\VinPhoto.exe,0"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VinPhotoDesktop" "UninstallString" '"$INSTDIR\Uninstall.exe"'
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VinPhotoDesktop" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
    WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VinPhotoDesktop" "NoModify" 1
    WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VinPhotoDesktop" "NoRepair" 1
    WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VinPhotoDesktop" "EstimatedSize" __SIZE__
  ${EndIf}
SectionEnd

Function un.onInit
  SetShellVarContext current
  StrCpy $TestMode 0
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/TESTMODE" $R1
  ${IfNot} ${Errors}
    StrCpy $TestMode 1
  ${EndIf}
  IfFileExists "$INSTDIR\.vinphoto-install" +2
    Abort
  FileOpen $R0 "$INSTDIR\.vinphoto-install" r
  FileRead $R0 $R1
  FileClose $R0
  StrCpy $R2 $R1 17
  ${If} $R2 != "VinPhoto.Windows."
    Abort
  ${EndIf}
  System::Call 'kernel32::OpenMutexW(i 0x00100000, i 0, w "Local\VinPhoto.Desktop") p.r0'
  StrCpy $R0 $0
  ${If} $R0 != 0
    System::Call 'kernel32::CloseHandle(p r0)'
  ${EndIf}
  ${If} $R0 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "请先关闭 VinPhoto，再卸载。" /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

Section "Uninstall"
__DELETE_LINES__
  Delete "$INSTDIR\Uninstall.exe"
__REMOVE_LINES__
  RMDir "$INSTDIR"
  ${If} $TestMode == 0
    Delete "$DESKTOP\VinPhoto.lnk"
    Delete "$SMPROGRAMS\VinPhoto\VinPhoto.lnk"
    Delete "$SMPROGRAMS\VinPhoto\卸载 VinPhoto.lnk"
    RMDir "$SMPROGRAMS\VinPhoto"
    DeleteRegKey HKCU "Software\VinPhoto"
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VinPhotoDesktop"
  ${EndIf}
SectionEnd
'''
for key,value in {'__OUTPUT__':str(output),'__RUNTIME__':str(runtime),'__ICON__':str(assets/'VinPhoto.ico'),'__SIZE__':str(sum(p.stat().st_size for p in files)//1024),'__DELETE_LINES__':'\n'.join(delete_lines),'__REMOVE_LINES__':'\n'.join(remove_lines)}.items():script=script.replace(key,value)
(output/'VinPhoto.nsi').write_text(script,encoding='utf-8-sig')
print('Installer definition prepared with',len(files),'application files')
