# The Atrium wizard on top of the assisted installer of electron-builder: one page with the
# choices, the progress and a last page, in the look of the app. Installing itself (files,
# registry, updates, /S and /D) stays with electron-builder, only the pages are ours.
#
# electron-builder expands these macros: customPageAfterChangeDir, customFinishPage, customInstall,
# customUnWelcomePage, customUninstallPage, customInstallMode, customCheckAppRunning and
# customHeader. An update the app starts itself (--updated) asks nothing: progress, then the app.
# The file is compiled twice, for the installer and with BUILD_UNINSTALLER for the uninstaller.
# Warnings are errors, so everything is defined only where it is used.
#
# All sizes are pixels at 100%; AtPx scales them to the screen. The window:
#   270 px picture (installer-side.png) | page, 378 px wide with 36 px around it
#                                       | two buttons at the bottom right

ManifestDPIAware true

!ifndef BUILD_UNINSTALLER
  !include "installer-progress.nsh"
!endif

!define AT_WIDTH 720
!define AT_HEIGHT 440
!define AT_SIDE 270
!define AT_PAGE_X 306
!define AT_PAGE_Y 34
!define AT_PAGE_W 378
!define AT_PAGE_H 326
!define AT_BUTTON_Y 372
!define AT_BUTTON_H 40

# The colours of the light theme in styles/tokens.css (RRGGBB), and for Windows calls (0xBBGGRR).
!define AT_TEXT "15171C"
!define AT_MUTED "626877"
!define AT_ACCENT "058479"
!define AT_ACCENT_BGR 0x798405
!define AT_ACCENT_SOFT_BGR 0xF2F3E6
!define AT_CAPTION_BGR 0x798405

!ifdef BUILD_UNINSTALLER
  !define AT_UN "un."
  !define MUI_CUSTOMFUNCTION_UNGUIINIT un.AtGuiInit
  !define MUI_CUSTOMFUNCTION_UNABORT un.AtUserAbort
!else
  !define AT_UN ""
  !define MUI_CUSTOMFUNCTION_GUIINIT AtGuiInit
  !define MUI_CUSTOMFUNCTION_ABORT AtUserAbort
!endif

# OUT = PX scaled to the screen.
!macro AtPx OUT PX
  IntOp ${OUT} ${PX} * $AtDpi
  IntOp ${OUT} ${OUT} / 96
!macroend
!define AtPx "!insertmacro AtPx"

# Moves a window to a place in the layout.
!macro AtMove HWND X Y W H
  ${AtPx} $R1 ${X}
  ${AtPx} $R2 ${Y}
  ${AtPx} $R3 ${W}
  ${AtPx} $R4 ${H}
  System::Call 'user32::SetWindowPos(p ${HWND}, p 0, i R1, i R2, i R3, i R4, i 0x34)' # NOZORDER, NOACTIVATE, FRAMECHANGED
!macroend
!define AtMove "!insertmacro AtMove"

# A control on the page that nsDialogs made. The handle is in OUT.
!macro AtControl OUT KIND X Y W H TEXT
  ${AtPx} $R1 ${X}
  ${AtPx} $R2 ${Y}
  ${AtPx} $R3 ${W}
  ${AtPx} $R4 ${H}
  ${NSD_Create${KIND}} $R1 $R2 $R3 $R4 "${TEXT}"
  Pop ${OUT}
  SendMessage ${OUT} ${WM_SETFONT} $AtFont 0
  SetCtlColors ${OUT} ${AT_TEXT} FFFFFF
!macroend
!define AtControl "!insertmacro AtControl"

# Page title with a line of text under it.
!macro AtHeading TITLE TEXT
  ${AtControl} $R0 Label 0 0 ${AT_PAGE_W} 40 "${TITLE}"
  SendMessage $R0 ${WM_SETFONT} $AtFontTitle 0
  ${AtControl} $R0 Label 0 42 ${AT_PAGE_W} 44 "${TEXT}"
  SetCtlColors $R0 ${AT_MUTED} FFFFFF
!macroend
!define AtHeading "!insertmacro AtHeading"

# Creates the nsDialogs page, white, on the place of the page.
!macro AtPageBegin
  nsDialogs::Create 1018
  Pop $AtPage
  ${If} $AtPage == error
    Abort
  ${EndIf}
  SetCtlColors $AtPage "" FFFFFF
!macroend
!define AtPageBegin "!insertmacro AtPageBegin"

# The last page. NSIS switched the X of the window off while it was busy; it may be used again.
!macro AtLastPage
  StrCpy $AtDone 1
  System::Call 'user32::GetSystemMenu(p $HWNDPARENT, i 0)p.r0'
  System::Call 'user32::EnableMenuItem(p r0, i 0xF060, i 0)' # SC_CLOSE
!macroend

# Shows the two buttons: the main one (goes on) and the quiet one (stops). "" hides a button.
!macro AtButtons MAIN QUIET
  Push "${MAIN}"
  Push "${QUIET}"
  Call ${AT_UN}AtSetButtons
!macroend
!define AtButtons "!insertmacro AtButtons"

# ---- Shared by the installer and the uninstaller ----

!macro AtShared
  Var AtDpi
  Var AtPage
  Var AtFont
  Var AtFontBold
  Var AtFontTitle
  Var AtDone

  Function ${AT_UN}AtGuiInit
    System::Call 'user32::GetDC(p 0)p.r0'
    System::Call 'gdi32::GetDeviceCaps(p r0, i 88)i.s' # LOGPIXELSX
    Pop $AtDpi
    System::Call 'user32::ReleaseDC(p 0, p r0)'

    CreateFont $AtFont "Segoe UI" 10 400
    CreateFont $AtFontBold "Segoe UI Semibold" 10 600
    CreateFont $AtFontTitle "Segoe UI Semibold" 19 600

    # Title bar in the colour of the picture. Windows 11 only, older versions ignore it.
    System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 20, *i 1, i 4)' # white buttons
    System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 35, *i ${AT_CAPTION_BGR}, i 4)'
    System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 36, *i 0xFFFFFF, i 4)'

    # The size of the window: ours plus its borders, in the middle of the screen.
    System::Call '*(i, i, i, i)p.r9'
    System::Call 'user32::GetWindowRect(p $HWNDPARENT, p r9)'
    System::Call '*$9(i.r1, i.r2, i.r3, i.r4)'
    System::Call 'user32::GetClientRect(p $HWNDPARENT, p r9)'
    System::Call '*$9(i, i, i.r5, i.r6)'
    ${AtPx} $7 ${AT_WIDTH}
    ${AtPx} $8 ${AT_HEIGHT}
    IntOp $3 $3 - $1
    IntOp $3 $3 - $5
    IntOp $3 $3 + $7
    IntOp $4 $4 - $2
    IntOp $4 $4 - $6
    IntOp $4 $4 + $8
    System::Call 'user32::SystemParametersInfoW(i 48, i 0, p r9, i 0)' # SPI_GETWORKAREA
    System::Call '*$9(i.r1, i.r2, i.r5, i.r6)'
    System::Free $9
    IntOp $5 $5 + $1
    IntOp $5 $5 - $3
    IntOp $5 $5 / 2
    IntOp $6 $6 + $2
    IntOp $6 $6 - $4
    IntOp $6 $6 / 2
    System::Call 'user32::SetWindowPos(p $HWNDPARENT, p 0, i r5, i r6, i r3, i r4, i 0x14)'
    SetCtlColors $HWNDPARENT "" FFFFFF

    # Show the focus only when someone uses the keyboard, like Windows itself does.
    SendMessage $HWNDPARENT 0x127 0x10001 0 # WM_CHANGEUISTATE: UIS_SET, UISF_HIDEFOCUS

    # Hide everything of the classic wizard: header, lines, name at the bottom and Back.
    !insertmacro AtHide $HWNDPARENT 1028
    !insertmacro AtHide $HWNDPARENT 1034
    !insertmacro AtHide $HWNDPARENT 1035
    !insertmacro AtHide $HWNDPARENT 1036
    !insertmacro AtHide $HWNDPARENT 1037
    !insertmacro AtHide $HWNDPARENT 1038
    !insertmacro AtHide $HWNDPARENT 1039
    !insertmacro AtHide $HWNDPARENT 1045
    !insertmacro AtHide $HWNDPARENT 1046
    !insertmacro AtHide $HWNDPARENT 1256
    # NSIS shows Back again on every page, so it gets no size.
    GetDlgItem $0 $HWNDPARENT 3
    ${AtMove} $0 0 0 0 0

    # NSIS puts every page where this (invisible) control is.
    GetDlgItem $0 $HWNDPARENT 1018
    ${AtMove} $0 ${AT_PAGE_X} ${AT_PAGE_Y} ${AT_PAGE_W} ${AT_PAGE_H}

    # The picture, scaled once by GDI+ so it is sharp on every screen.
    InitPluginsDir
    File "/oname=$PLUGINSDIR\side.png" "${BUILD_RESOURCES_DIR}\installer-side.png"
    ${AtPx} $1 ${AT_SIDE}
    ${AtPx} $2 ${AT_HEIGHT}
    System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "", i 0x5000000E, i 0, i 0, i r1, i r2, p $HWNDPARENT, p 0, p 0, p 0)p.r3' # CHILD, VISIBLE, SS_BITMAP
    System::Call '*(i 1, p 0, i 0, i 0)p.r9'
    System::Call 'gdiplus::GdiplusStartup(*p .r0, p r9, p 0)'
    System::Free $9
    System::Call 'gdiplus::GdipCreateBitmapFromFile(w "$PLUGINSDIR\side.png", *p .r4)'
    System::Call 'gdiplus::GdipCreateBitmapFromScan0(i r1, i r2, i 0, i 0x22009, p 0, *p .r5)' # 32 bit RGB
    System::Call 'gdiplus::GdipGetImageGraphicsContext(p r5, *p .r6)'
    System::Call 'gdiplus::GdipSetInterpolationMode(p r6, i 7)' # bicubic, high quality
    System::Call 'gdiplus::GdipSetPixelOffsetMode(p r6, i 2)'
    System::Call 'gdiplus::GdipDrawImageRectI(p r6, p r4, i 0, i 0, i r1, i r2)'
    System::Call 'gdiplus::GdipCreateHBITMAPFromBitmap(p r5, *p .r7, i 0xFFFFFFFF)'
    SendMessage $3 0x172 0 $7 # STM_SETIMAGE
    System::Call 'gdiplus::GdipDeleteGraphics(p r6)'
    System::Call 'gdiplus::GdipDisposeImage(p r5)'
    System::Call 'gdiplus::GdipDisposeImage(p r4)'
  FunctionEnd

  # The X, Escape or the quiet button. On the last page everything went well, so say so.
  Function ${AT_UN}AtUserAbort
    ${If} $AtDone == 1
      SetErrorLevel 0 # NSIS closes the window itself, with 1 for "cancelled" unless told otherwise
    ${EndIf}
  FunctionEnd

  # Stack: text of the main button, text of the quiet button. Placed from right to left, each as
  # wide as its text needs.
  Function ${AT_UN}AtSetButtons
    Pop $R9
    Pop $1
    Push $R9
    IntOp $7 ${AT_PAGE_X} + ${AT_PAGE_W}
    ${AtPx} $7 $7
    GetDlgItem $0 $HWNDPARENT 1
    StrCpy $2 0xFF${AT_ACCENT}
    StrCpy $3 0xFFFFFF
    Call ${AT_UN}AtDrawButton
    Pop $1
    GetDlgItem $0 $HWNDPARENT 2
    StrCpy $2 0xFFE6F3F2
    StrCpy $3 ${AT_ACCENT_BGR}
    Call ${AT_UN}AtDrawButton
  FunctionEnd

  # Turns a button of the wizard into a round one with a picture of the text. It stays a real
  # button, so the keyboard and screen readers keep working.
  # In: $0 button, $1 text, $2 colour (ARGB), $3 text colour (BGR), $7 right edge in pixels.
  # Out: $7 the right edge for the next button.
  Function ${AT_UN}AtDrawButton
    ${If} $1 == ""
      ShowWindow $0 ${SW_HIDE}
      EnableWindow $0 0
      Return
    ${EndIf}
    SendMessage $0 ${WM_SETTEXT} 0 "STR:$1"

    # Size: the text with space around it.
    System::Call 'gdi32::CreateCompatibleDC(p 0)p.r5'
    System::Call 'gdi32::SelectObject(p r5, p $AtFontBold)'
    System::Call '*(i 0, i 0, i 0, i 0)p.r9'
    System::Call 'user32::DrawTextW(p r5, w r1, i -1, p r9, i 0x420)' # SINGLELINE, CALCRECT
    System::Call '*$9(i, i, i.r6, i)'
    System::Free $9
    ${AtPx} $4 48
    IntOp $6 $6 + $4
    ${AtPx} $4 104
    ${If} $6 < $4
      StrCpy $6 $4
    ${EndIf}
    ${AtPx} $4 ${AT_BUTTON_H}
    ${AtPx} $8 20 # twice the radius of the corners

    # The shape, by GDI+ for smooth corners. The angles are floats: 180, 270, 0 and 90.
    System::Call 'gdiplus::GdipCreateBitmapFromScan0(i r6, i r4, i 0, i 0x22009, p 0, *p .R5)'
    System::Call 'gdiplus::GdipGetImageGraphicsContext(p R5, *p .R6)'
    System::Call 'gdiplus::GdipGraphicsClear(p R6, i 0xFFFFFFFF)'
    System::Call 'gdiplus::GdipSetSmoothingMode(p R6, i 4)'
    System::Call 'gdiplus::GdipSetPixelOffsetMode(p R6, i 4)'
    System::Call 'gdiplus::GdipCreatePath(i 0, *p .R7)'
    IntOp $R1 $6 - $8
    IntOp $R2 $4 - $8
    System::Call 'gdiplus::GdipAddPathArcI(p R7, i 0, i 0, i r8, i r8, i 0x43340000, i 0x42B40000)'
    System::Call 'gdiplus::GdipAddPathArcI(p R7, i R1, i 0, i r8, i r8, i 0x43870000, i 0x42B40000)'
    System::Call 'gdiplus::GdipAddPathArcI(p R7, i R1, i R2, i r8, i r8, i 0, i 0x42B40000)'
    System::Call 'gdiplus::GdipAddPathArcI(p R7, i 0, i R2, i r8, i r8, i 0x42B40000, i 0x42B40000)'
    System::Call 'gdiplus::GdipClosePathFigure(p R7)'
    System::Call 'gdiplus::GdipCreateSolidFill(i r2, *p .R8)'
    System::Call 'gdiplus::GdipFillPath(p R6, p R8, p R7)'
    System::Call 'gdiplus::GdipCreateHBITMAPFromBitmap(p R5, *p .R9, i 0xFFFFFFFF)'
    System::Call 'gdiplus::GdipDeleteBrush(p R8)'
    System::Call 'gdiplus::GdipDeletePath(p R7)'
    System::Call 'gdiplus::GdipDeleteGraphics(p R6)'
    System::Call 'gdiplus::GdipDisposeImage(p R5)'

    # Copy it to a bitmap of 24 bits: text of Windows has no transparency (alpha), so on the bitmap
    # of GDI+ it would become a hole.
    System::Call 'gdi32::CreateCompatibleDC(p 0)p.R6'
    System::Call 'gdi32::SelectObject(p R6, p R9)p.R7'
    System::Call '*(i 40, i r6, i r4, &i2 1, &i2 24, i 0, i 0, i 0, i 0, i 0, i 0)p.r9' # BITMAPINFOHEADER
    System::Call 'gdi32::CreateDIBSection(p 0, p r9, i 0, p 0, p 0, i 0)p.R1'
    System::Free $9
    System::Call 'gdi32::SelectObject(p r5, p R1)p.R5'
    System::Call 'gdi32::BitBlt(p r5, i 0, i 0, i r6, i r4, p R6, i 0, i 0, i 0xCC0020)'
    System::Call 'gdi32::SelectObject(p R6, p R7)'
    System::Call 'gdi32::DeleteDC(p R6)'
    System::Call 'gdi32::DeleteObject(p R9)'
    StrCpy $R9 $R1

    # The text, by Windows itself so it looks like all other text.
    System::Call 'gdi32::SetBkMode(p r5, i 1)'
    System::Call 'gdi32::SetTextColor(p r5, i r3)'
    System::Call '*(i 0, i 0, i r6, i r4)p.r9'
    System::Call 'user32::DrawTextW(p r5, w r1, i -1, p r9, i 0x25)' # CENTER, VCENTER, SINGLELINE
    System::Free $9
    System::Call 'gdi32::SelectObject(p r5, p R5)'
    System::Call 'gdi32::DeleteDC(p r5)'

    # The button is 3 pixels larger on every side than what you see: that cuts its own border off.
    # Buttons may normally draw outside their region (CS_PARENTDC), so switch that off.
    System::Call 'user32::GetClassLongW(p r0, i -26)i.R1'
    IntOp $R1 $R1 & 0xFFFFFF7F
    System::Call 'user32::SetClassLongW(p r0, i -26, i R1)'
    System::Call 'uxtheme::SetWindowTheme(p r0, w " ", w " ")'
    System::Call 'user32::GetWindowLongW(p r0, i -16)i.R1'
    IntOp $R1 $R1 | 0x8080 # BS_BITMAP, BS_FLAT
    System::Call 'user32::SetWindowLongW(p r0, i -16, i R1)'
    IntOp $R1 $7 - $6
    IntOp $R1 $R1 - 3
    ${AtPx} $R2 ${AT_BUTTON_Y}
    IntOp $R2 $R2 - 3
    IntOp $R3 $6 + 6
    IntOp $R4 $4 + 6
    System::Call 'user32::SetWindowPos(p r0, p 0, i R1, i R2, i R3, i R4, i 0x34)'
    SendMessage $0 0xF7 0 $R9 $R1 # BM_SETIMAGE
    ${If} $R1 <> 0
      System::Call 'gdi32::DeleteObject(p R1)'
    ${EndIf}
    EnableWindow $0 1
    ShowWindow $0 ${SW_SHOW}
    IntOp $R3 $6 + 3
    IntOp $R4 $4 + 3
    System::Call 'gdi32::CreateRectRgn(i 3, i 3, i R3, i R4)p.R1'
    System::Call 'user32::SetWindowRgn(p r0, p R1, i 1)'

    IntOp $7 $7 - $6
    ${AtPx} $R1 10
    IntOp $7 $7 - $R1
  FunctionEnd

  # The page with the progress bar. NSIS makes it, this only changes how it looks.
  # Stack: title, text.
  Function ${AT_UN}AtProgress
    ${AtButtons} "" ""
    FindWindow $R5 "#32770" "" $HWNDPARENT
    ${AtMove} $R5 ${AT_PAGE_X} ${AT_PAGE_Y} ${AT_PAGE_W} ${AT_PAGE_H}
    SetCtlColors $R5 "" FFFFFF
    !insertmacro AtHide $R5 1006 # text
    !insertmacro AtHide $R5 1027 # button for the log
    !insertmacro AtHide $R5 1016 # log

    Pop $0
    !insertmacro AtStatic 42 62
    SendMessage $R0 ${WM_SETFONT} $AtFont 1
    SetCtlColors $R0 ${AT_MUTED} FFFFFF
    Pop $0
    !insertmacro AtStatic 0 40
    SendMessage $R0 ${WM_SETFONT} $AtFontTitle 1
    SetCtlColors $R0 ${AT_TEXT} FFFFFF

    GetDlgItem $0 $R5 1004
    !insertmacro AtBarLook
    ${AtMove} $0 0 122 ${AT_PAGE_W} 6
  FunctionEnd
!macroend

# Makes the progress bar in $0 flat, in the accent colour: no theme, no border.
!macro AtBarLook
  System::Call 'uxtheme::SetWindowTheme(p r0, w " ", w " ")'
  System::Call 'user32::GetWindowLongW(p r0, i -16)i.r1'
  IntOp $1 $1 & 0xFF7FFFFF # no WS_BORDER
  System::Call 'user32::SetWindowLongW(p r0, i -16, i r1)'
  System::Call 'user32::SetWindowLongW(p r0, i -20, i 0)'
  SendMessage $0 0x409 0 ${AT_ACCENT_BGR} # PBM_SETBARCOLOR
  SendMessage $0 0x2001 0 ${AT_ACCENT_SOFT_BGR} # PBM_SETBKCOLOR
!macroend

!macro AtHide PARENT ID
  GetDlgItem $0 ${PARENT} ${ID}
  ShowWindow $0 ${SW_HIDE}
!macroend

# The text in $0 on the page with the progress bar, which is not an nsDialogs page.
# In: $R5 the page. Out: $R0 the handle.
!macro AtStatic Y H
  !insertmacro AtStaticAt 0 ${Y} ${AT_PAGE_W} ${H} 0x50000000
!macroend

# The same on any place, with a style: 0x50000000 is CHILD and VISIBLE, 2 more is SS_RIGHT.
!macro AtStaticAt X Y W H STYLE
  ${AtPx} $R1 ${X}
  ${AtPx} $R2 ${Y}
  ${AtPx} $R3 ${W}
  ${AtPx} $R4 ${H}
  System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w r0, i ${STYLE}, i R1, i R2, i R3, i R4, p R5, p 0, p 0, p 0)p.R0'
!macroend

# ---- Shared: is Atrium still running? ----

# Replaces the check of electron-builder, which starts PowerShell three times (3 to 6 s each, so
# up to half a minute per update counting the old uninstaller). tasklist answers at once. Only the
# app counts: its core (atriumd) stops with it, and that name may also be a core run from source.
# On an update the app has already quit, so this mostly finds nothing.
!macro customCheckAppRunning
  !ifndef BUILD_UNINSTALLER
    !include "installer-extract.nsh"
  !endif
  StrCpy $R1 0
  ${Do}
    nsExec::Exec `"$CmdPath" /C tasklist /FI "USERNAME eq %USERNAME%" /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${APP_EXECUTABLE_FILENAME}\""`
    Pop $R0
    ${If} $R0 != 0
      ${Break}
    ${EndIf}
    ${If} $R1 == 0
    ${AndIfNot} ${isUpdated}
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK +2
      Quit
    ${EndIf}
    ${If} $R1 == 0
      DetailPrint "$(appClosing)"
    ${EndIf}
    nsExec::Exec `"$CmdPath" /C taskkill /F /FI "USERNAME eq %USERNAME%" /IM "${APP_EXECUTABLE_FILENAME}"`
    Pop $R0
    Sleep 500
    IntOp $R1 $R1 + 1
    ${If} $R1 > 10
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY +2
      Quit
      StrCpy $R1 1
    ${EndIf}
  ${Loop}
!macroend

# ---- Installer ----

# Our page asks who the app is for, so the page of electron-builder is never shown. It has
# already set the mode in a process that was started as administrator.
!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    Abort
  !endif
!macroend

!macro customPageAfterChangeDir
  !insertmacro AtShared

  !define /math AT_SIZE_MB ${APP_64_UNPACKED_SIZE} / 1024

  Var AtOldVersion
  Var AtDesktop # 1 or 0 from the checkbox, empty when nobody was asked
  Var AtDesktopBox
  Var AtForAll
  Var AtFolder

  !insertmacro AtProgressFunctions

  Function AtOptions
    # The process with administrator rights: take over what was chosen, and install.
    ${If} ${UAC_IsInnerInstance}
    ${AndIf} ${UAC_IsAdmin}
      !insertmacro UAC_AsUser_GetGlobalVar $INSTDIR
      !insertmacro UAC_AsUser_GetGlobalVar $AtDesktop
      !insertmacro UAC_AsUser_GetGlobalVar $AtOldVersion
      Abort
    ${EndIf}

    ReadRegStr $AtOldVersion SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" DisplayVersion
    # An update the app started itself: nothing to ask, straight to the progress.
    ${If} ${isUpdated}
      Abort
    ${EndIf}
    ${AtPageBegin}

    ${If} $AtOldVersion == ""
      ${AtHeading} "$(AtInstallTitle)" "$(AtInstallText)"
      ${AtControl} $R0 Label 0 94 ${AT_PAGE_W} 20 "$(AtWho)"
      SendMessage $R0 ${WM_SETFONT} $AtFontBold 0
      ${AtControl} $R5 RadioButton 0 118 ${AT_PAGE_W} 24 "$(AtOnlyMe)"
      ${AtControl} $AtForAll RadioButton 0 144 ${AT_PAGE_W} 24 "$(AtEveryone)"
      ${If} $installMode == "all"
        ${NSD_Check} $AtForAll
      ${Else}
        ${NSD_Check} $R5
      ${EndIf}
      ${NSD_OnClick} $R5 AtWhoChanged
      ${NSD_OnClick} $AtForAll AtWhoChanged
    ${ElseIf} $AtOldVersion == "${VERSION}"
      ${AtHeading} "$(AtAgainTitle)" "$(AtAgainText)"
    ${Else}
      ${AtHeading} "$(AtUpdateTitle)" "$(AtUpdateText)"
    ${EndIf}

    # An update has no question above the folder, so the rest moves up.
    StrCpy $R6 190
    ${If} $AtOldVersion != ""
      StrCpy $R6 122
    ${EndIf}
    ${AtControl} $R0 Label 0 $R6 ${AT_PAGE_W} 20 "$(AtWhere)"
    SendMessage $R0 ${WM_SETFONT} $AtFontBold 0
    IntOp $R6 $R6 + 23
    ${AtControl} $AtFolder Label 0 $R6 ${AT_PAGE_W} 20 "$INSTDIR"
    ${NSD_AddStyle} $AtFolder 0x8080 # SS_PATHELLIPSIS, SS_NOPREFIX
    SetCtlColors $AtFolder ${AT_MUTED} FFFFFF
    IntOp $R6 $R6 + 23
    ${AtControl} $R0 Link 0 $R6 200 22 "$(AtChange)"
    SetCtlColors $R0 ${AT_ACCENT} FFFFFF
    ${NSD_OnClick} $R0 AtChooseFolder
    ${AtControl} $R0 Label 218 $R6 160 20 "${AT_SIZE_MB} MB"
    ${NSD_AddStyle} $R0 ${SS_RIGHT}
    SetCtlColors $R0 ${AT_MUTED} FFFFFF
    IntOp $R6 $R6 + 42
    ${AtControl} $AtDesktopBox CheckBox 0 $R6 ${AT_PAGE_W} 24 "$(AtShortcut)"
    # On an update keep it as it is: someone may have removed the shortcut.
    ${If} $AtOldVersion == ""
    ${OrIf} ${FileExists} "$DESKTOP\${SHORTCUT_NAME}.lnk"
      ${NSD_Check} $AtDesktopBox
    ${EndIf}

    ${If} $AtOldVersion == ""
    ${OrIf} $AtOldVersion == "${VERSION}"
      ${AtButtons} "$(AtInstall)" "$(AtCancel)"
    ${Else}
      ${AtButtons} "$(AtUpdate)" "$(AtCancel)"
    ${EndIf}
    nsDialogs::Show
  FunctionEnd

  Function AtWhoChanged
    Pop $0
    ${NSD_GetState} $AtForAll $0
    ${If} $0 == ${BST_CHECKED}
      !insertmacro setInstallModePerAllUsers
    ${Else}
      !insertmacro setInstallModePerUser
    ${EndIf}
    ${NSD_SetText} $AtFolder "$INSTDIR"
  FunctionEnd

  Function AtChooseFolder
    Pop $0
    nsDialogs::SelectFolderDialog "$(AtChooseTitle)" "$INSTDIR"
    Pop $0
    ${If} $0 == error
      Return
    ${EndIf}
    # Always a folder of our own: uninstalling removes the whole folder.
    StrCpy $1 $0 1 -1
    ${If} $1 == "\"
      StrCpy $0 $0 -1
    ${EndIf}
    ${GetFileName} "$0" $1
    ${If} $1 != "${APP_FILENAME}"
      StrCpy $0 "$0\${APP_FILENAME}"
    ${EndIf}
    StrCpy $INSTDIR $0
    ${NSD_SetText} $AtFolder "$INSTDIR"
  FunctionEnd

  Function AtOptionsLeave
    ${NSD_GetState} $AtDesktopBox $0
    StrCpy $AtDesktop 0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $AtDesktop 1
    ${EndIf}

    ${GetRoot} "$INSTDIR" $0
    ClearErrors
    ${DriveSpace} "$0\" "/D=F /S=M" $1
    ${IfNot} ${Errors}
    ${AndIf} $1 < ${AT_SIZE_MB}
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(AtNoSpace)"
      Abort
    ${EndIf}

    ${If} $installMode == "all"
    ${AndIfNot} ${UAC_IsAdmin}
      # A second process with administrator rights goes on from here (see AtOptions). $0 is the
      # error, $1 is 1 when that process did the work, $2 is its exit code.
      ShowWindow $HWNDPARENT ${SW_HIDE}
      !insertmacro UAC_RunElevated
      ${If} $0 = 0
      ${AndIf} $1 = 1
      ${AndIf} $2 <> 0x666666 # not an administrator after all, see initMultiUser
        SetErrorLevel $2
        Quit
      ${EndIf}
      # 1223: the question of Windows was answered with No, so just go back to the page.
      ${If} $0 <> 1223
        MessageBox MB_OK|MB_ICONSTOP|MB_TOPMOST|MB_SETFOREGROUND "$(loginWithAdminAccount)"
      ${EndIf}
      ShowWindow $HWNDPARENT ${SW_SHOW}
      BringToFront
      Abort
    ${EndIf}
  FunctionEnd

  Function AtInstalling
    ${If} ${isUpdated}
      Push "$(AtUpdatingTitle)"
      Push "$(AtUpdatingText)"
    ${Else}
      Push "$(AtBusyTitle)"
      Push "$(AtBusyText)"
    ${EndIf}
    Call AtProgress
    Call AtProgressPage
  FunctionEnd

  Page custom AtOptions AtOptionsLeave
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW AtInstalling
!macroend

# After the files and the shortcuts of electron-builder: do what the checkbox says.
!macro customInstall
  ${If} $AtDesktop == "0"
    WinShell::UninstShortcut "$newDesktopLink"
    Delete "$newDesktopLink"
  ${ElseIf} $AtDesktop == "1"
  ${AndIfNot} ${FileExists} "$newDesktopLink"
    CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
  ${EndIf}
  Push 1000
  Call AtSetProgress
!macroend

!macro customFinishPage
  Function AtFinish
    # An update the app started: open it again at once instead of asking. The window stays until
    # then: Windows checks the new files first, which can take a few seconds.
    ${If} ${isUpdated}
    ${AndIf} ${isForceRun}
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "--updated"
      HideWindow
      Abort
    ${EndIf}
    !insertmacro AtLastPage
    ${AtPageBegin}
    ${If} $AtOldVersion == ""
      ${AtHeading} "$(AtReadyTitle)" "$(AtReadyText)"
    ${Else}
      ${AtHeading} "$(AtUpdatedTitle)" "$(AtUpdatedText)"
    ${EndIf}
    ${AtButtons} "$(AtOpen)" "$(AtClose)"
    nsDialogs::Show
  FunctionEnd

  Function AtFinishLeave
    StrCpy $1 ""
    ${If} ${isUpdated}
      StrCpy $1 "--updated"
    ${EndIf}
    HideWindow
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  Page custom AtFinish AtFinishLeave
!macroend

# ---- Uninstaller ----

!macro customUnWelcomePage
  !insertmacro AtShared

  Function un.AtConfirm
    ${AtPageBegin}
    ${AtHeading} "$(AtRemoveTitle)" "$(AtRemoveText)"
    ${AtButtons} "$(AtRemove)" "$(AtCancel)"
    nsDialogs::Show
  FunctionEnd

  Function un.AtRemoving
    Push "$(AtRemovingTitle)"
    Push "$(AtRemovingText)"
    Call un.AtProgress
  FunctionEnd

  UninstPage custom un.AtConfirm
  !include "uninstaller-mode.nsh"
!macroend

!macro customUninstallPage
  Function un.AtRemoved
    !insertmacro AtLastPage
    ${AtPageBegin}
    ${AtHeading} "$(AtRemovedTitle)" "$(AtRemovedText)"
    ${AtButtons} "$(AtClose)" ""
    nsDialogs::Show
  FunctionEnd

  # electron-builder always adds the classic last page after this one.
  Function un.AtSkip
    Abort
  FunctionEnd

  UninstPage custom un.AtRemoved
  !define MUI_PAGE_CUSTOMFUNCTION_PRE un.AtSkip
!macroend

# ---- Texts ----

# English for everybody, as in the app, whatever language Windows has. Without these two macros
# the wizard follows Windows, in the languages below.
!macro customInit
  StrCpy $LANGUAGE ${LANG_ENGLISH}
!macroend
!macro customUnInit
  StrCpy $LANGUAGE ${LANG_ENGLISH}
!macroend

# One text in every language of installerLanguages in electron-builder.yml.
!macro AtText NAME EN NL DE FR ES
  LangString ${NAME} ${LANG_ENGLISH} "${EN}"
  LangString ${NAME} ${LANG_DUTCH} "${NL}"
  LangString ${NAME} ${LANG_GERMAN} "${DE}"
  LangString ${NAME} ${LANG_FRENCH} "${FR}"
  LangString ${NAME} ${LANG_SPANISHINTERNATIONAL} "${ES}"
!macroend
!define AtText "!insertmacro AtText"

!macro customHeader
  # Go on to the last page by itself.
  AutoCloseWindow true

  !define N "${PRODUCT_NAME}"
  !define V "${VERSION}"
  ${AtText} AtCancel "Cancel" "Annuleren" "Abbrechen" "Annuler" "Cancelar"
  ${AtText} AtClose "Close" "Sluiten" "Schließen" "Fermer" "Cerrar"
  !ifndef BUILD_UNINSTALLER
    ${AtText} AtInstall "Install" "Installeren" "Installieren" "Installer" "Instalar"
    ${AtText} AtUpdate "Update" "Bijwerken" "Aktualisieren" "Mettre à jour" "Actualizar"
    ${AtText} AtOpen "Open ${N}" "${N} openen" "${N} öffnen" "Ouvrir ${N}" "Abrir ${N}"

    ${AtText} AtInstallTitle "Install ${N}" "${N} installeren" "${N} installieren" "Installer ${N}" "Instalar ${N}"
    ${AtText} AtInstallText "Your chats from different apps, together in one place." "Je chats van verschillende apps, samen op één plek." "Deine Chats aus verschiedenen Apps, an einem Ort." "Vos discussions de différentes applis, au même endroit." "Tus chats de distintas aplicaciones, en un solo lugar."
    ${AtText} AtUpdateTitle "Update ${N}" "${N} bijwerken" "${N} aktualisieren" "Mettre à jour ${N}" "Actualizar ${N}"
    ${AtText} AtUpdateText "From version $AtOldVersion to ${V}. Your chats and settings stay as they are." "Van versie $AtOldVersion naar ${V}. Je chats en instellingen blijven zoals ze zijn." "Von Version $AtOldVersion auf ${V}. Deine Chats und Einstellungen bleiben erhalten." "De la version $AtOldVersion à la ${V}. Vos discussions et réglages sont conservés." "De la versión $AtOldVersion a la ${V}. Tus chats y ajustes se conservan."
    ${AtText} AtAgainTitle "Reinstall ${N}" "${N} opnieuw installeren" "${N} neu installieren" "Réinstaller ${N}" "Reinstalar ${N}"
    ${AtText} AtAgainText "You already have version ${V}. Your chats and settings stay as they are." "Je hebt versie ${V} al. Je chats en instellingen blijven zoals ze zijn." "Du hast Version ${V} bereits. Deine Chats und Einstellungen bleiben erhalten." "Vous avez déjà la version ${V}. Vos discussions et réglages sont conservés." "Ya tienes la versión ${V}. Tus chats y ajustes se conservan."

    ${AtText} AtWho "Install for" "Installeren voor" "Installieren für" "Installer pour" "Instalar para"
    ${AtText} AtOnlyMe "Only me" "Alleen voor mij" "Nur für mich" "Moi uniquement" "Solo para mí"
    ${AtText} AtEveryone "Everyone on this computer (needs an administrator)" "Iedereen op deze computer (beheerder nodig)" "Alle auf diesem Computer (Administrator nötig)" "Tous les utilisateurs (administrateur requis)" "Todos los usuarios (requiere administrador)"
    ${AtText} AtWhere "Folder" "Map" "Ordner" "Dossier" "Carpeta"
    ${AtText} AtChange "Change folder" "Andere map kiezen" "Ordner ändern" "Changer de dossier" "Cambiar carpeta"
    ${AtText} AtChooseTitle "Choose where to install ${N}" "Kies waar je ${N} wilt installeren" "Wähle, wo ${N} installiert werden soll" "Choisissez où installer ${N}" "Elige dónde instalar ${N}"
    ${AtText} AtShortcut "Put a shortcut on the desktop" "Snelkoppeling op het bureaublad" "Verknüpfung auf dem Desktop" "Raccourci sur le bureau" "Acceso directo en el escritorio"
    ${AtText} AtNoSpace "There is not enough free space on this disk. ${N} needs ${AT_SIZE_MB} MB." "Er is te weinig ruimte vrij op deze schijf. ${N} heeft ${AT_SIZE_MB} MB nodig." "Auf diesem Laufwerk ist zu wenig Platz frei. ${N} braucht ${AT_SIZE_MB} MB." "Il n'y a pas assez d'espace libre sur ce disque. ${N} a besoin de ${AT_SIZE_MB} Mo." "No hay suficiente espacio libre en este disco. ${N} necesita ${AT_SIZE_MB} MB."

    ${AtText} AtBusyTitle "Installing ${N}" "${N} wordt geïnstalleerd" "${N} wird installiert" "Installation de ${N}" "Instalando ${N}"
    ${AtText} AtBusyText "This can take a minute." "Dit kan een minuut duren." "Das kann eine Minute dauern." "Cela peut prendre une minute." "Puede tardar un minuto."
    ${AtText} AtUpdatingTitle "Updating ${N}" "${N} wordt bijgewerkt" "${N} wird aktualisiert" "Mise à jour de ${N}" "Actualizando ${N}"
    ${AtText} AtUpdatingText "This can take a minute. ${N} opens by itself when it is done." "Dit kan een minuut duren. ${N} opent vanzelf als het klaar is." "Das kann eine Minute dauern. ${N} öffnet sich danach von selbst." "Cela peut prendre une minute. ${N} s'ouvrira tout seul ensuite." "Puede tardar un minuto. ${N} se abrirá solo al terminar."
    ${AtText} AtVersionNew "Version ${V}" "Versie ${V}" "Version ${V}" "Version ${V}" "Versión ${V}"
    ${AtText} AtVersionFromTo "Version $AtOldVersion to ${V}" "Versie $AtOldVersion naar ${V}" "Version $AtOldVersion auf ${V}" "Version $AtOldVersion à ${V}" "Versión $AtOldVersion a ${V}"
    ${AtText} AtStepOld "Remove the old version" "Oude versie verwijderen" "Alte Version entfernen" "Supprimer l'ancienne version" "Eliminar la versión anterior"
    ${AtText} AtStepUnpack "Unpack the files" "Bestanden uitpakken" "Dateien entpacken" "Décompresser les fichiers" "Descomprimir los archivos"
    ${AtText} AtStepCopy "Put the files in place" "Bestanden plaatsen" "Dateien ablegen" "Mettre les fichiers en place" "Colocar los archivos"
    ${AtText} AtStepFinish "Finish" "Afronden" "Abschließen" "Terminer" "Finalizar"
    ${AtText} AtReadyTitle "${N} is ready" "${N} is klaar" "${N} ist bereit" "${N} est prêt" "${N} está listo"
    ${AtText} AtReadyText "Open it and add your first chat account." "Open de app en voeg je eerste chataccount toe." "Öffne die App und füge dein erstes Chat-Konto hinzu." "Ouvrez l'application et ajoutez votre premier compte." "Abre la aplicación y añade tu primera cuenta de chat."
    ${AtText} AtUpdatedTitle "${N} is up to date" "${N} is bijgewerkt" "${N} ist aktuell" "${N} est à jour" "${N} está actualizado"
    ${AtText} AtUpdatedText "Version ${V} is installed." "Versie ${V} is geïnstalleerd." "Version ${V} ist installiert." "La version ${V} est installée." "La versión ${V} está instalada."
  !else
    ${AtText} AtRemove "Remove" "Verwijderen" "Entfernen" "Supprimer" "Eliminar"
    ${AtText} AtRemoveTitle "Remove ${N}?" "${N} verwijderen?" "${N} entfernen?" "Supprimer ${N} ?" "¿Eliminar ${N}?"
    ${AtText} AtRemoveText "Your chats and settings stay on this computer. They are back when you install ${N} again." "Je chats en instellingen blijven op deze computer staan. Installeer je ${N} opnieuw, dan zijn ze er weer." "Deine Chats und Einstellungen bleiben auf diesem Computer. Nach einer neuen Installation sind sie wieder da." "Vos discussions et réglages restent sur cet ordinateur. Vous les retrouverez si vous réinstallez ${N}." "Tus chats y ajustes se quedan en este ordenador. Volverán a estar ahí si instalas ${N} de nuevo."
    ${AtText} AtRemovingTitle "Removing ${N}" "${N} wordt verwijderd" "${N} wird entfernt" "Suppression de ${N}" "Eliminando ${N}"
    ${AtText} AtRemovingText "Almost done." "Bijna klaar." "Fast fertig." "Presque terminé." "Casi listo."
    ${AtText} AtRemovedTitle "${N} is removed" "${N} is verwijderd" "${N} wurde entfernt" "${N} est supprimé" "${N} se ha eliminado"
    ${AtText} AtRemovedText "Your chats and settings are still on this computer." "Je chats en instellingen staan nog op deze computer." "Deine Chats und Einstellungen sind noch auf diesem Computer." "Vos discussions et réglages sont toujours sur cet ordinateur." "Tus chats y ajustes siguen en este ordenador."
  !endif
  !undef N
  !undef V
!macroend
