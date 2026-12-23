# The progress of the installer: a percentage, a bar and the list of steps. Included by
# installer.nsh. NSIS moves its own bar per instruction of the script, which says nothing about the
# time it takes, so this counts the bytes that are unpacked and copied.
# The uninstaller is done in a moment and keeps the bar of NSIS.

# Where every step starts and how much of the whole it is, in thousandths.
!define AT_FROM_1 0
!define AT_FROM_2 100
!define AT_SPAN_2 600
!define AT_FROM_3 700
!define AT_SPAN_3 200
!define AT_FROM_4 900

# Starts step N.
!macro AtStep N
  StrCpy $AtStepNow ${N}
  Call AtShowStep
  Push ${AT_FROM_${N}}
  Call AtSetProgress
!macroend

# A step in the list at height $R6: a mark and a text.
!macro AtStepRow N TEXT
  StrCpy $0 ""
  !insertmacro AtStaticAt 0 $R6 24 24 0x50000000
  StrCpy $AtMark${N} $R0
  SendMessage $R0 ${WM_SETFONT} $AtFontMark 1
  StrCpy $0 "${TEXT}"
  !insertmacro AtStaticAt 26 $R6 352 24 0x50000000
  StrCpy $AtStep${N} $R0
  StrCpy $AtTop${N} $R6
  IntOp $R6 $R6 + 28
!macroend

# $R0 is the height of the step that is busy.
!macro AtStepLook N
  ${If} $AtStepNow > ${N}
    !insertmacro AtStepState ${N} "✓" ${AT_ACCENT} ${AT_TEXT} $AtFont
  ${ElseIf} $AtStepNow == ${N}
    !insertmacro AtStepState ${N} "●" ${AT_ACCENT} ${AT_TEXT} $AtFontBold
    StrCpy $R0 $AtTop${N}
  ${Else}
    !insertmacro AtStepState ${N} "○" ${AT_MUTED} ${AT_MUTED} $AtFont
  ${EndIf}
!macroend

!macro AtStepState N MARK MARKCOLOR COLOR FONT
  SetCtlColors $AtMark${N} ${MARKCOLOR} FFFFFF
  SendMessage $AtMark${N} ${WM_SETTEXT} 0 "STR:${MARK}"
  SetCtlColors $AtStep${N} ${COLOR} FFFFFF
  SendMessage $AtStep${N} ${WM_SETFONT} ${FONT} 1
!macroend

!macro AtProgressFunctions
  Var AtBar # empty without a window
  Var AtPercent
  Var AtFontMark
  Var AtShown
  Var AtShownPercent
  Var AtTotal # kB in the package
  Var AtCopied # kB
  Var AtCallback
  Var AtStepNow
  Var AtMark1
  Var AtMark2
  Var AtMark3
  Var AtMark4
  Var AtStep1
  Var AtStep2
  Var AtStep3
  Var AtStep4
  Var AtTop1
  Var AtTop2
  Var AtTop3
  Var AtTop4
  Var AtBusy

  # Adds the progress to the page that AtProgress made. In: $R5 the page.
  Function AtProgressPage
    !insertmacro AtHide $R5 1004
    ${AtPx} $R2 132
    ${AtPx} $R3 ${AT_PAGE_W}
    ${AtPx} $R4 8
    System::Call 'user32::CreateWindowExW(i 0, w "msctls_progress32", w "", i 0x50000001, i 0, i R2, i R3, i R4, p R5, p 0, p 0, p 0)p.r0' # PBS_SMOOTH
    StrCpy $AtBar $0
    !insertmacro AtBarLook
    SendMessage $AtBar 0x406 0 1000 # PBM_SETRANGE32

    StrCpy $0 "$(AtVersionNew)"
    ${If} $AtOldVersion != ""
    ${AndIf} $AtOldVersion != "${VERSION}"
      StrCpy $0 "$(AtVersionFromTo)"
    ${EndIf}
    !insertmacro AtStaticAt 0 102 270 22 0x50000000
    SendMessage $R0 ${WM_SETFONT} $AtFont 1
    SetCtlColors $R0 ${AT_MUTED} FFFFFF
    StrCpy $0 "0%"
    !insertmacro AtStaticAt 278 88 100 38 0x50000002
    StrCpy $AtPercent $R0
    SendMessage $AtPercent ${WM_SETFONT} $AtFontTitle 1
    SetCtlColors $AtPercent ${AT_ACCENT} FFFFFF

    # Without an older version there is nothing to remove, so that step is left out.
    CreateFont $AtFontMark "Segoe UI Symbol" 10 400
    StrCpy $R6 164
    ${If} $AtOldVersion != ""
      !insertmacro AtStepRow 1 "$(AtStepOld)"
    ${EndIf}
    !insertmacro AtStepRow 2 "$(AtStepUnpack)"
    !insertmacro AtStepRow 3 "$(AtStepCopy)"
    !insertmacro AtStepRow 4 "$(AtStepFinish)"

    # A small bar that keeps moving behind the step that is busy. Windows moves it by itself, also
    # while the installer waits: the virus scanner can hold one file for many seconds.
    System::Call 'user32::CreateWindowExW(i 0, w "msctls_progress32", w "", i 0x50000009, i 0, i 0, i 0, i 0, p R5, p 0, p 0, p 0)p.r0' # PBS_SMOOTH, PBS_MARQUEE
    StrCpy $AtBusy $0
    !insertmacro AtBarLook
    SendMessage $AtBusy 0x40A 1 40 # PBM_SETMARQUEE
    !insertmacro AtStep 1
  FunctionEnd

  # Marks step $AtStepNow as busy and the ones before it as done.
  Function AtShowStep
    ${If} $AtBar == ""
      Return
    ${EndIf}
    Push $R0
    Push $R1
    Push $R2
    Push $R3
    Push $R4
    StrCpy $R0 ""
    !insertmacro AtStepLook 1
    !insertmacro AtStepLook 2
    !insertmacro AtStepLook 3
    !insertmacro AtStepLook 4
    ${If} $R0 != ""
      IntOp $R0 $R0 + 9
      ${AtMove} $AtBusy 318 $R0 60 4
    ${EndIf}
    Pop $R4
    Pop $R3
    Pop $R2
    Pop $R1
    Pop $R0
  FunctionEnd

  # Stack: how far everything is, in thousandths. Never goes back.
  Function AtSetProgress
    Exch $0
    ${If} $AtBar != ""
    ${AndIf} $0 > $AtShown
      StrCpy $AtShown $0
      SendMessage $AtBar 0x402 $0 0 # PBM_SETPOS
      IntOp $0 $0 / 10
      ${If} $0 != $AtShownPercent
        StrCpy $AtShownPercent $0
        SendMessage $AtPercent ${WM_SETTEXT} 0 "STR:$0%"
      ${EndIf}
    ${EndIf}
    Pop $0
  FunctionEnd

  # Called by Nsis7z while it unpacks. Stack: bytes done, bytes in total.
  Function AtUnpacked
    Exch $R8
    Exch
    Exch $R9
    # In kB, because NSIS counts with 32 bits.
    IntOp $R8 $R8 / 1024
    IntOp $R9 $R9 / 1024
    ${If} $R9 > 0
      StrCpy $AtTotal $R9
      IntOp $R8 $R8 * ${AT_SPAN_2}
      IntOp $R8 $R8 / $R9
      IntOp $R8 $R8 + ${AT_FROM_2}
      Push $R8
      Call AtSetProgress
    ${EndIf}
    Pop $R9
    Pop $R8
  FunctionEnd

  # Copies a folder with everything in it. Stack: to, from. Sets the error flag when a file fails.
  Function AtCopyFolder
    Exch $R1 # from
    Exch
    Exch $R2 # to
    Push $R3
    Push $R4
    Push $R5
    StrCpy $R5 ""
    CreateDirectory "$R2"
    FindFirst $R3 $R4 "$R1\*"
    ${DoWhile} $R4 != ""
      ${If} $R4 != "."
      ${AndIf} $R4 != ".."
        ${If} ${FileExists} "$R1\$R4\*.*"
          Push "$R2\$R4"
          Push "$R1\$R4"
          Call AtCopyFolder
          ${If} ${Errors}
            StrCpy $R5 failed
          ${EndIf}
        ${Else}
          Call AtCopyFile
        ${EndIf}
        ${If} $R5 == failed
          ${Break}
        ${EndIf}
      ${EndIf}
      FindNext $R3 $R4
    ${Loop}
    FindClose $R3
    ClearErrors
    ${If} $R5 == failed
      SetErrors
    ${EndIf}
    Pop $R5
    Pop $R4
    Pop $R3
    Pop $R2
    Pop $R1
  FunctionEnd

  # Copies the file $R4 from folder $R1 to folder $R2. $R5 is "failed" when that did not work.
  # Windows tells how far it is by calling back: System then puts "callback" and a number on the
  # stack, and calling it again gives the answer and goes on. At the end it is the result.
  Function AtCopyFile
    Push $0
    Push $1
    Push $2
    StrCpy $1 0
    StrCpy $2 0
    System::Get '(l .r2, l .r1, l, l, i, i, p, p, p) iss'
    Pop $AtCallback
    StrCpy $0 $AtCallback
    System::Call 'kernel32::CopyFileExW(w "$R1\$R4", w "$R2\$R4", k r0, p 0, p 0, i 0)i.s'
    ${Do}
      Pop $0
      StrCpy $0 $0 8
      ${If} $0 != "callback"
        ${Break}
      ${EndIf}
      ${If} $AtTotal > 0
        IntOp $1 $1 / 1024
        IntOp $1 $1 + $AtCopied
        IntOp $1 $1 * ${AT_SPAN_3}
        IntOp $1 $1 / $AtTotal
        IntOp $1 $1 + ${AT_FROM_3}
        Push $1
        Call AtSetProgress
      ${EndIf}
      Push 0 # PROGRESS_CONTINUE
      System::Call $AtCallback
    ${Loop}
    System::Free $AtCallback
    ${If} $0 != 1
      StrCpy $R5 failed
    ${EndIf}
    IntOp $2 $2 / 1024
    IntOp $AtCopied $AtCopied + $2
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd
!macroend
