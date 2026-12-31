# Included by electron-builder in both the installer and the uninstaller.
#
# Closes everything running from the install folder before files are replaced:
# the window, its detached Host (dream-host.exe), Host Manager, and bundled
# tools such as the Claude CLI. Any of them holds files open, which makes the
# upgrade fail.
#
# This replaces electron-builder's check, which runs PowerShell. PowerShell can
# be blocked by policy or broken by an inherited PSModulePath (for one, when
# Dream was started from PowerShell 7); the check then looks for Dream.exe
# alone, misses the Host, and stops at "Dream cannot be closed".

!macro customCheckAppRunning
  !insertmacro dreamCloseProcesses
!macroend

# Finds processes whose executable is under $INSTDIR, except this one.
#   $R0  how many are running
#   $R1  the file name of one of them (the window's, if it is running)
# TERMINATE is 1 to end each one and wait for it to exit.
!macro dreamScanProcesses TERMINATE
  StrCpy $R0 0
  StrCpy $R1 ""
  StrCpy $R2 "$INSTDIR\"
  StrLen $R3 $R2
  System::Call 'kernel32::GetCurrentProcessId() i .R4'

  # EnumProcesses writes 4-byte process IDs: room for 16384 of them.
  System::Alloc 65536
  Pop $R5
  System::Call 'psapi::EnumProcesses(p R5, i 65536, *i .R6) i .r0'
  ${If} $0 = 0
    StrCpy $R6 0
  ${EndIf}

  StrCpy $R7 0
  ${While} $R7 < $R6
    IntPtrOp $0 $R5 + $R7
    System::Call '*$0(i .r1)'
    IntOp $R7 $R7 + 4
    ${If} $1 <> 0
    ${AndIf} $1 <> $R4
      # PROCESS_QUERY_LIMITED_INFORMATION: allowed even for elevated processes.
      System::Call 'kernel32::OpenProcess(i 0x1000, i 0, i r1) p .r2'
      ${If} $2 P<> 0
        StrCpy $3 ""
        System::Call 'kernel32::QueryFullProcessImageName(p r2, i 0, t .r3, *i ${NSIS_MAX_STRLEN}) i .r0'
        System::Call 'kernel32::CloseHandle(p r2)'
        StrCpy $4 $3 $R3
        ${If} $0 <> 0
        ${AndIf} $4 == $R2
          IntOp $R0 $R0 + 1
          ${If} $R1 != "${APP_EXECUTABLE_FILENAME}"
            StrCpy $R1 $3 "" $R3
          ${EndIf}
          !if ${TERMINATE} == 1
            # PROCESS_TERMINATE | SYNCHRONIZE
            System::Call 'kernel32::OpenProcess(i 0x100001, i 0, i r1) p .r2'
            ${If} $2 P<> 0
              System::Call 'kernel32::TerminateProcess(p r2, i 1)'
              System::Call 'kernel32::WaitForSingleObject(p r2, i 5000)'
              System::Call 'kernel32::CloseHandle(p r2)'
            ${EndIf}
          !endif
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndWhile}
  System::Free $R5
!macroend

!macro dreamCloseProcesses
  !define DREAM_CLOSE "dreamClose${__LINE__}"
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  Push $R7
  Push $R8

  !insertmacro dreamScanProcesses 0
  ${If} ${isUpdated}
    # A window that is still quitting may be saving: give it a moment. The Host
    # outlives the window on purpose, so there is no use waiting for it.
    StrCpy $R8 0
    ${While} $R8 < 6
      ${If} $R1 != "${APP_EXECUTABLE_FILENAME}"
        ${ExitWhile}
      ${EndIf}
      Sleep 250
      IntOp $R8 $R8 + 1
      !insertmacro dreamScanProcesses 0
    ${EndWhile}
  ${ElseIf} $R1 == "${APP_EXECUTABLE_FILENAME}"
    # Ask only about a Dream the user can see. With just background processes
    # left there is nothing they could close, so nothing to ask.
    MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK ${DREAM_CLOSE}
    SetErrorLevel 2
    Quit
  ${EndIf}

  ${DREAM_CLOSE}:
  # One pass can miss a process started while it ran (a tool the Host was
  # launching), so repeat until a pass finds nothing.
  StrCpy $R8 0
  ${Do}
    !insertmacro dreamScanProcesses 1
    ${If} $R0 = 0
      ${ExitDo}
    ${EndIf}
    DetailPrint "$(appClosing)"
    IntOp $R8 $R8 + 1
    ${If} $R8 >= 20
      # Only a process this user may not end, such as an elevated one.
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)$\n$\n$R1" /SD IDCANCEL IDRETRY ${DREAM_CLOSE}
      SetErrorLevel 2
      Quit
    ${EndIf}
    Sleep 250
  ${Loop}

  Pop $R8
  Pop $R7
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
  !undef DREAM_CLOSE
!macroend
