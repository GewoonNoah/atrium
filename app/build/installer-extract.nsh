# Unpacks the app and puts it in its folder, like extractUsing7za in the extractAppPackage.nsh of
# electron-builder, but counting the bytes for the progress page. Included by customCheckAppRunning
# in installer.nsh: that is the only place between the macro of electron-builder and its use.
!macroundef extractUsing7za
!macro extractUsing7za FILE
  !insertmacro AtStep 2
  Push $OUTDIR
  CreateDirectory "$PLUGINSDIR\7z-out"
  ClearErrors
  SetOutPath "$PLUGINSDIR\7z-out"
  GetFunctionAddress $R0 AtUnpacked
  Nsis7z::ExtractWithCallback "${FILE}" $R0
  Pop $R0
  SetOutPath $R0

  !insertmacro AtStep 3
  # First our own way, which knows how far it is. If any file fails, the way of electron-builder
  # below does all of them again, with its retries and its question.
  StrCpy $R1 0
  ${IfNot} ${Silent}
    StrCpy $AtCopied 0
    ClearErrors
    Push "$OUTDIR"
    Push "$PLUGINSDIR\7z-out"
    Call AtCopyFolder
    IfErrors 0 AtDoneExtract
  ${EndIf}

  AtLoopExtract:
    IntOp $R1 $R1 + 1
    ClearErrors
    CopyFiles /SILENT "$PLUGINSDIR\7z-out\*" $OUTDIR
    IfErrors 0 AtDoneExtract

    DetailPrint `Can't modify "${PRODUCT_NAME}"'s files.`
    ${If} $R1 < 5
      Goto AtRetryExtract
    ${Else}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDRETRY IDCANCEL AtAbortExtract
    ${EndIf}

    # The last resort: straight over the old files, ignoring errors.
    RMDir /r "$PLUGINSDIR\7z-out"
    Nsis7z::Extract "${FILE}"
    Goto AtDoneExtract

  AtAbortExtract:
    Quit

  AtRetryExtract:
    Sleep 1000
    Goto AtLoopExtract

  AtDoneExtract:
  !insertmacro AtStep 4
!macroend
