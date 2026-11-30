; Custom Black & White NSIS Setup UI for OrcaPlayer
; Matches src/renderer/styles.css:
;   --bg: #000000, --surface: #0c0c0c, --raised: #1a1a1a, --line: #2e2e2e, --fg: #ffffff, --muted: #9a9a9a

!include WinMessages.nsh
!include LogicLib.nsh
!include nsDialogs.nsh

!define MUI_BGCOLOR "000000"
!define MUI_TEXTCOLOR "FFFFFF"
!define MUI_DIRECTORYPAGE_BGCOLOR "1A1A1A"
!define MUI_DIRECTORYPAGE_TEXTCOLOR "FFFFFF"
!define MUI_INSTFILESPAGE_COLORS "FFFFFF 0C0C0C"
!define MUI_HEADER_TRANSPARENT_TEXT
!define MUI_HEADERIMAGE_UNBITMAP "${BUILD_RESOURCES_DIR}\installerHeader.bmp"
!define MUI_CUSTOMFUNCTION_GUIINIT OrcaGuiInit
!define MUI_CUSTOMFUNCTION_UNGUIINIT un.OrcaGuiInit

Var OrcaFontHero
Var OrcaFontHeader
Var OrcaFontBold
Var OrcaFontSub
Var OrcaFontRadioDot

Var OrcaCard1Border
Var OrcaCard1Bg
Var OrcaCard1Dot
Var OrcaCard1Title
Var OrcaCard1Sub

Var OrcaCard2Border
Var OrcaCard2Bg
Var OrcaCard2Dot
Var OrcaCard2Title
Var OrcaCard2Sub

Var OrcaInfoBorder
Var OrcaInfoBg

!ifndef BUILD_UNINSTALLER
  Var OrcaRunBorder
  Var OrcaRunBg
  Var OrcaRunCheck
  Var OrcaRunLabel
  ; "1" when OrcaPlayer was already installed: every page then says "Reinstall" instead of "Install"
  Var OrcaIsReinstall
  Var OrcaInstHeader
  Var OrcaInstSub
  Var OrcaDoneHeader
  Var OrcaDoneSub
!endif

; ─── Helper: Make a static label opaque & non-clipping so layered cards paint cleanly ───
!macro OrcaOpaqueCtrl CTRL_HWND
  System::Call 'user32::GetWindowLong(p ${CTRL_HWND}, i -16) i .r19'
  IntOp $R9 $R9 & 0xFBFFFFFF ; strip WS_CLIPSIBLINGS (0x04000000)
  System::Call 'user32::SetWindowLong(p ${CTRL_HWND}, i -16, i $R9)'
  System::Call 'user32::GetWindowLong(p ${CTRL_HWND}, i -20) i .r19'
  IntOp $R9 $R9 & 0xFFFFFFDF ; strip WS_EX_TRANSPARENT (0x00000020)
  System::Call 'user32::SetWindowLong(p ${CTRL_HWND}, i -20, i $R9)'
!macroend

; ─── Helper: Replace MUI title/text with labels that fit a 2-line hero title ───
; Reads the (localized) text of the native controls, hides them, and re-creates them
; with a taller title area so long titles never get clipped.
!macro OrcaRelayoutTitleText TITLE_HWND TEXT_HWND
  System::Call 'user32::GetWindowText(p ${TITLE_HWND}, t .R0, i ${NSIS_MAX_STRLEN})'
  System::Call 'user32::GetWindowText(p ${TEXT_HWND}, t .R1, i ${NSIS_MAX_STRLEN})'
  ShowWindow ${TITLE_HWND} ${SW_HIDE}
  ShowWindow ${TEXT_HWND} ${SW_HIDE}

  ${NSD_CreateLabel} 120u 10u 196u 40u "$R0"
  Pop $0
  !insertmacro OrcaOpaqueCtrl $0
  SendMessage $0 ${WM_SETFONT} $OrcaFontHero 1
  SetCtlColors $0 "FFFFFF" "000000"

  ${NSD_CreateLabel} 120u 56u 196u 120u "$R1"
  Pop $0
  !insertmacro OrcaOpaqueCtrl $0
  SendMessage $0 ${WM_SETFONT} $OrcaFontSub 1
  SetCtlColors $0 "9A9A9A" "000000"
!macroend

; ─── Helper: Position INNER_HWND inset by exact 1px inside OUTER_HWND ────────
!macro OrcaInset1px OUTER_HWND INNER_HWND PARENT_HWND
  System::Call '*(i 0, i 0, i 0, i 0) p .r19'
  System::Call 'user32::GetWindowRect(p ${OUTER_HWND}, p $R9)'
  System::Call 'user32::MapWindowPoints(p 0, p ${PARENT_HWND}, p $R9, i 2)'
  System::Call '*$R9(i .r4, i .r5, i .r6, i .r7)'
  System::Free $R9
  IntOp $6 $6 - $4
  IntOp $7 $7 - $5
  IntOp $4 $4 + 1
  IntOp $5 $5 + 1
  IntOp $6 $6 - 2
  IntOp $7 $7 - 2
  System::Call 'user32::SetWindowPos(p ${INNER_HWND}, p 0, i $4, i $5, i $6, i $7, i 0x0014)'
!macroend

; ─── Helper: Convert a 3D etched static line into a flat 1px #2E2E2E line ───
!macro OrcaFlatLine CTRL_ID
  GetDlgItem $0 $HWNDPARENT ${CTRL_ID}
  ${If} $0 != 0
    System::Call 'user32::GetWindowLong(p $0, i -16) i .r3'
    IntOp $3 $3 & 0xFFFFFFE0 ; strip SS_TYPEMASK (removes SS_ETCHEDHORZ)
    System::Call 'user32::SetWindowLong(p $0, i -16, i $3)'
    SetCtlColors $0 "2E2E2E" "2E2E2E"
    System::Call 'user32::GetWindowRect(p $0, p $1)'
    System::Call 'user32::MapWindowPoints(p 0, p $HWNDPARENT, p $1, i 2)'
    System::Call '*$1(i .r4, i .r5, i .r6, i .r7)'
    System::Call 'user32::SetWindowPos(p $0, p 0, i 0, i $5, i $2, i 1, i 0x0014)'
  ${EndIf}
!macroend

; ─── Helper: One black strip on top of a button edge ─────────────────────────
; Plain statics without SS_NOTIFY are click-through, so the button stays clickable.
; Not SS_BLACKRECT: that paints COLOR_WINDOWFRAME, which is grey on current Windows 11.
!macro OrcaMaskStrip PARENT_HWND X Y W H
  System::Call 'user32::CreateWindowEx(i 0, t "STATIC", t "", i 0x50000000, i ${X}, i ${Y}, i ${W}, i ${H}, p ${PARENT_HWND}, p 0, p 0, p 0) p .R8'
  SetCtlColors $R8 "000000" "000000"
  System::Call 'user32::SetWindowPos(p $R8, p 0, i 0, i 0, i 0, i 0, i 0x0013)'
!macroend

; ─── Helper: Hide the theme's light button border, leaving only the dark fill ───
; DarkMode_Explorer draws a 2px white/grey ring and ignores SetWindowRgn when repainting,
; so the ring is covered instead. Call ONCE per button per dialog: strips are never removed.
; WS_CLIPSIBLINGS stops the button repainting (hover, press) over its strips.
!macro OrcaMaskButtonBorder CTRL_HWND PARENT_HWND
  ${If} ${CTRL_HWND} != 0
    System::Call 'user32::GetWindowLong(p ${CTRL_HWND}, i -16) i .R9'
    IntOp $R9 $R9 | 0x04000000
    System::Call 'user32::SetWindowLong(p ${CTRL_HWND}, i -16, i $R9)'

    System::Call '*(i 0, i 0, i 0, i 0) p .R9'
    System::Call 'user32::GetWindowRect(p ${CTRL_HWND}, p $R9)'
    System::Call 'user32::MapWindowPoints(p 0, p ${PARENT_HWND}, p $R9, i 2)'
    System::Call '*$R9(i .r4, i .r5, i .r6, i .r7)'
    System::Free $R9

    IntOp $R7 $6 - $4 ; width
    IntOp $R6 $7 - $5 ; height
    IntOp $R5 $6 - 3  ; right strip x
    IntOp $R4 $7 - 3  ; bottom strip y
    !insertmacro OrcaMaskStrip ${PARENT_HWND} $4 $5 3 $R6
    !insertmacro OrcaMaskStrip ${PARENT_HWND} $4 $5 $R7 3
    !insertmacro OrcaMaskStrip ${PARENT_HWND} $R5 $5 3 $R6
    !insertmacro OrcaMaskStrip ${PARENT_HWND} $4 $R4 $R7 3
  ${EndIf}
!macroend

; ─── Helper: Keep navigation buttons (< Back, Next >, Cancel) non-default ────
!macro OrcaStyleNavButtons
  ; Clear default push button ID so MUI / Windows never re-forces BS_DEFPUSHBUTTON
  SendMessage $HWNDPARENT 0x0401 0 0 ; DM_SETDEFID = 0x0401, wID = 0

  ; Clear BS_DEFPUSHBUTTON (0x0001) from Next/Install button (1)
  ; Windows UxTheme paints a glaring 2px solid white box around default pushbuttons.
  ; Stripping BS_DEFPUSHBUTTON restores the clean, subtle dark border matching Cancel.
  GetDlgItem $0 $HWNDPARENT 1
  ${If} $0 != 0
    System::Call 'user32::GetWindowLong(p $0, i -16) i .r3'
    IntOp $3 $3 & 0xFFFFFFFE ; strip BS_DEFPUSHBUTTON
    System::Call 'user32::SetWindowLong(p $0, i -16, i $3)'
    SendMessage $0 0x00F4 0 1 ; BM_SETSTYLE = 0x00F4, BS_PUSHBUTTON = 0, redraw = 1
  ${EndIf}
!macroend

; ─── Outer Window Initialization (Installer & Uninstaller) ───────────────────
!macro OrcaInitOuterWindow
  ; Enable Windows 10/11 dark titlebar (#000000), white caption text (#FFFFFF), and #2E2E2E border
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 20, *i 1, i 4)'
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 19, *i 1, i 4)'
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 34, *i 0x002E2E2E, i 4)'
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 35, *i 0x00000000, i 4)'
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 36, *i 0x00FFFFFF, i 4)'

  CreateFont $OrcaFontHero "Segoe UI" "15" "700"
  CreateFont $OrcaFontHeader "Segoe UI" "11" "700"
  CreateFont $OrcaFontBold "Segoe UI" "9" "700"
  CreateFont $OrcaFontSub "Segoe UI" "9" "400"
  CreateFont $OrcaFontRadioDot "Segoe UI Symbol" "11" "700"

  ; Allocate a 16-byte RECT buffer in $1
  System::Call '*(i 0, i 0, i 0, i 0) p .r1'

  ; Outer dialog background (#000000)
  SetCtlColors $HWNDPARENT "FFFFFF" "000000"

  ; Header surface (#0C0C0C) and typography
  GetDlgItem $0 $HWNDPARENT 1034
  SetCtlColors $0 "FFFFFF" "0C0C0C"

  GetDlgItem $0 $HWNDPARENT 1037
  SendMessage $0 ${WM_SETFONT} $OrcaFontHeader 1
  SetCtlColors $0 "FFFFFF" "0C0C0C"
  ; Expand header title height by 6px so descenders like 'g' in "Installing" never clip
  System::Call 'user32::GetWindowRect(p $0, p $1)'
  System::Call 'user32::MapWindowPoints(p 0, p $HWNDPARENT, p $1, i 2)'
  System::Call '*$1(i .r4, i .r5, i .r6, i .r7)'
  IntOp $6 $6 - $4
  IntOp $7 $7 - $5
  IntOp $7 $7 + 6
  IntOp $5 $5 - 2
  System::Call 'user32::SetWindowPos(p $0, p 0, i $4, i $5, i $6, i $7, i 0x0014)'

  GetDlgItem $0 $HWNDPARENT 1038
  SendMessage $0 ${WM_SETFONT} $OrcaFontSub 1
  SetCtlColors $0 "9A9A9A" "0C0C0C"

  GetDlgItem $0 $HWNDPARENT 1046
  SetCtlColors $0 "FFFFFF" "0C0C0C"

  ; Measure client width into $2 for full-bleed 1px #2E2E2E divider lines
  System::Call 'user32::GetClientRect(p $HWNDPARENT, p $1)'
  System::Call '*$1(i, i, i .r2, i .r3)'

  !insertmacro OrcaFlatLine 1036
  !insertmacro OrcaFlatLine 1035
  !insertmacro OrcaFlatLine 1045

  ; Clear and banish the etched branding shadow control (1028) so it never reappears on page transitions
  GetDlgItem $0 $HWNDPARENT 1028
  SendMessage $0 ${WM_SETTEXT} 0 "STR:"
  System::Call 'user32::SetWindowPos(p $0, p 0, i -1000, i -1000, i 0, i 0, i 0x0014)'
  ShowWindow $0 ${SW_HIDE}

  ; Move branding label (1256) cleanly into bottom-left footer bar aligned with Cancel button (2)
  GetDlgItem $0 $HWNDPARENT 2
  System::Call 'user32::GetWindowRect(p $0, p $1)'
  System::Call 'user32::MapWindowPoints(p 0, p $HWNDPARENT, p $1, i 2)'
  System::Call '*$1(i .r4, i .r5, i .r6, i .r7)'
  IntOp $5 $5 + 4

  GetDlgItem $0 $HWNDPARENT 1256
  SendMessage $0 ${WM_SETTEXT} 0 "STR:OrcaPlayer" ; default branding includes the version
  SendMessage $0 ${WM_SETFONT} $OrcaFontSub 1
  SetCtlColors $0 "5E5E5E" "000000"
  System::Call 'user32::SetWindowPos(p $0, p 0, i 15, i $5, i 140, i 18, i 0x0014)'

  ; Shift Back button (3) left by 8px to create an 8px black gap before Next button (1)
  ; MUI defaults to 0px gap, which causes Back and Next borders to collide and fuse.
  GetDlgItem $0 $HWNDPARENT 3
  System::Call 'user32::GetWindowRect(p $0, p $1)'
  System::Call 'user32::MapWindowPoints(p 0, p $HWNDPARENT, p $1, i 2)'
  System::Call '*$1(i .r4, i .r5, i .r6, i .r7)'
  IntOp $6 $6 - $4 ; width = right - left
  IntOp $7 $7 - $5 ; height = bottom - top
  IntOp $4 $4 - 8  ; shift left by 8px
  System::Call 'user32::SetWindowPos(p $0, p 0, i $4, i $5, i $6, i $7, i 0x0014)'

  System::Free $1

  ; Style navigation buttons (< Back, Next >, Cancel) with DarkMode_Explorer theme
  ; Note: Do NOT call SetCtlColors on buttons because NSIS attaches ctlcolorsWndProc
  ; which corrupts button state tracking, mouse capture, and click events.
  GetDlgItem $0 $HWNDPARENT 1
  System::Call 'uxtheme::SetWindowTheme(p $0, w "DarkMode_Explorer", p 0)'
  SendMessage $0 ${WM_SETFONT} $OrcaFontBold 1

  GetDlgItem $0 $HWNDPARENT 2
  System::Call 'uxtheme::SetWindowTheme(p $0, w "DarkMode_Explorer", p 0)'
  SendMessage $0 ${WM_SETFONT} $OrcaFontSub 1
  EnableWindow $0 1

  GetDlgItem $0 $HWNDPARENT 3
  System::Call 'uxtheme::SetWindowTheme(p $0, w "DarkMode_Explorer", p 0)'
  SendMessage $0 ${WM_SETFONT} $OrcaFontSub 1

  !insertmacro OrcaStyleNavButtons

  ; Outer buttons live for the whole wizard, so their strips are created only here
  GetDlgItem $0 $HWNDPARENT 1
  !insertmacro OrcaMaskButtonBorder $0 $HWNDPARENT
  GetDlgItem $0 $HWNDPARENT 2
  !insertmacro OrcaMaskButtonBorder $0 $HWNDPARENT
  GetDlgItem $0 $HWNDPARENT 3
  !insertmacro OrcaMaskButtonBorder $0 $HWNDPARENT

  System::Call 'user32::RedrawWindow(p $HWNDPARENT, p 0, p 0, i 0x0585)'
!macroend

; ─── Helper: Create a bordered dark feature card on Welcome page ─────────────
; Controls are created back-to-front (Border -> Bg -> Title -> Sub) so later controls paint on top.
!macro OrcaWelcomeFeatureCard Y_BORDER Y_BG Y_TITLE Y_SUB TITLE_TEXT SUB_TEXT
  ${NSD_CreateLabel} 120u ${Y_BORDER}u 196u 28u ""
  Pop $0
  !insertmacro OrcaOpaqueCtrl $0
  SetCtlColors $0 "2E2E2E" "2E2E2E"

  ${NSD_CreateLabel} 121u ${Y_BG}u 194u 26u ""
  Pop $1
  !insertmacro OrcaOpaqueCtrl $1
  SetCtlColors $1 "0C0C0C" "0C0C0C"
  !insertmacro OrcaInset1px $0 $1 $mui.WelcomePage

  ${NSD_CreateLabel} 129u ${Y_TITLE}u 178u 10u "${TITLE_TEXT}"
  Pop $2
  !insertmacro OrcaOpaqueCtrl $2
  SendMessage $2 ${WM_SETFONT} $OrcaFontBold 1
  SetCtlColors $2 "FFFFFF" "0C0C0C"

  ${NSD_CreateLabel} 129u ${Y_SUB}u 178u 10u "${SUB_TEXT}"
  Pop $3
  !insertmacro OrcaOpaqueCtrl $3
  SendMessage $3 ${WM_SETFONT} $OrcaFontSub 1
  SetCtlColors $3 "8C8C8C" "0C0C0C"
!macroend

; ─── Shared Install Mode Card Updater ────────────────────────────────────────
!macro OrcaUpdateInstallModeCards
  SendMessage $MultiUser.InstallModePage.AllUsers ${BM_GETCHECK} 0 0 $0
  ${If} $0 == ${BST_CHECKED}
    ; Card 1 (All Users) = Selected (#FFFFFF border, #1A1A1A surface, white dot)
    SetCtlColors $OrcaCard1Border "FFFFFF" "FFFFFF"
    SetCtlColors $OrcaCard1Bg "1A1A1A" "1A1A1A"
    SetCtlColors $OrcaCard1Dot "FFFFFF" "1A1A1A"
    SendMessage $OrcaCard1Dot ${WM_SETTEXT} 0 "STR:●"
    SetCtlColors $OrcaCard1Title "FFFFFF" "1A1A1A"
    SetCtlColors $OrcaCard1Sub "B0B0B0" "1A1A1A"

    ; Card 2 (Current User) = Unselected (#2E2E2E border, #0C0C0C surface, muted dot)
    SetCtlColors $OrcaCard2Border "2E2E2E" "2E2E2E"
    SetCtlColors $OrcaCard2Bg "0C0C0C" "0C0C0C"
    SetCtlColors $OrcaCard2Dot "6E6E6E" "0C0C0C"
    SendMessage $OrcaCard2Dot ${WM_SETTEXT} 0 "STR:○"
    SetCtlColors $OrcaCard2Title "CCCCCC" "0C0C0C"
    SetCtlColors $OrcaCard2Sub "7A7A7A" "0C0C0C"
  ${Else}
    ; Card 1 (All Users) = Unselected
    SetCtlColors $OrcaCard1Border "2E2E2E" "2E2E2E"
    SetCtlColors $OrcaCard1Bg "0C0C0C" "0C0C0C"
    SetCtlColors $OrcaCard1Dot "6E6E6E" "0C0C0C"
    SendMessage $OrcaCard1Dot ${WM_SETTEXT} 0 "STR:○"
    SetCtlColors $OrcaCard1Title "CCCCCC" "0C0C0C"
    SetCtlColors $OrcaCard1Sub "7A7A7A" "0C0C0C"

    ; Card 2 (Current User) = Selected
    SetCtlColors $OrcaCard2Border "FFFFFF" "FFFFFF"
    SetCtlColors $OrcaCard2Bg "1A1A1A" "1A1A1A"
    SetCtlColors $OrcaCard2Dot "FFFFFF" "1A1A1A"
    SendMessage $OrcaCard2Dot ${WM_SETTEXT} 0 "STR:●"
    SetCtlColors $OrcaCard2Title "FFFFFF" "1A1A1A"
    SetCtlColors $OrcaCard2Sub "B0B0B0" "1A1A1A"
  ${EndIf}
  System::Call 'user32::RedrawWindow(p $MultiUser.InstallModePage, p 0, p 0, i 0x0585)'
!macroend

; ─── Shared Install Mode Page Builder ────────────────────────────────────────
!macro OrcaBuildInstallModePage UN_PREFIX CARD1_SUB CARD2_SUB
  SetCtlColors $MultiUser.InstallModePage "FFFFFF" "000000"

  !insertmacro OrcaOpaqueCtrl $MultiUser.InstallModePage.Text
  SendMessage $MultiUser.InstallModePage.Text ${WM_SETFONT} $OrcaFontSub 1
  SetCtlColors $MultiUser.InstallModePage.Text "9A9A9A" "000000"

  ; Ensure navigation buttons are enabled and visible
  GetDlgItem $0 $HWNDPARENT 1
  EnableWindow $0 1
  ShowWindow $0 ${SW_SHOW}

  GetDlgItem $0 $HWNDPARENT 2
  EnableWindow $0 1
  ShowWindow $0 ${SW_SHOW}

  GetDlgItem $0 $HWNDPARENT 3
  EnableWindow $0 1
  ShowWindow $0 ${SW_SHOW}

  ; Read native radio button labels before hiding native controls
  System::Call 'user32::GetWindowText(p $MultiUser.InstallModePage.AllUsers, t .r8, i 256)'
  System::Call 'user32::GetWindowText(p $MultiUser.InstallModePage.CurrentUser, t .r9, i 256)'
  ShowWindow $MultiUser.InstallModePage.AllUsers ${SW_HIDE}
  ShowWindow $MultiUser.InstallModePage.CurrentUser ${SW_HIDE}

  ; ── Card 1: All Users (created back-to-front: Border -> Bg -> Dot -> Title -> Sub) ──
  ${NSD_CreateLabel} 0u 20u 300u 31u ""
  Pop $OrcaCard1Border
  !insertmacro OrcaOpaqueCtrl $OrcaCard1Border

  ${NSD_CreateLabel} 1u 21u 298u 29u ""
  Pop $OrcaCard1Bg
  !insertmacro OrcaOpaqueCtrl $OrcaCard1Bg
  !insertmacro OrcaInset1px $OrcaCard1Border $OrcaCard1Bg $MultiUser.InstallModePage

  ${NSD_CreateLabel} 11u 27u 14u 16u "○"
  Pop $OrcaCard1Dot
  !insertmacro OrcaOpaqueCtrl $OrcaCard1Dot
  SendMessage $OrcaCard1Dot ${WM_SETFONT} $OrcaFontRadioDot 1

  ${NSD_CreateLabel} 28u 25u 262u 11u "$8"
  Pop $OrcaCard1Title
  !insertmacro OrcaOpaqueCtrl $OrcaCard1Title
  SendMessage $OrcaCard1Title ${WM_SETFONT} $OrcaFontBold 1

  ${NSD_CreateLabel} 28u 37u 262u 10u "${CARD1_SUB}"
  Pop $OrcaCard1Sub
  !insertmacro OrcaOpaqueCtrl $OrcaCard1Sub
  SendMessage $OrcaCard1Sub ${WM_SETFONT} $OrcaFontSub 1

  ; ── Card 2: Current User (created back-to-front: Border -> Bg -> Dot -> Title -> Sub) ──
  ${NSD_CreateLabel} 0u 54u 300u 31u ""
  Pop $OrcaCard2Border
  !insertmacro OrcaOpaqueCtrl $OrcaCard2Border

  ${NSD_CreateLabel} 1u 55u 298u 29u ""
  Pop $OrcaCard2Bg
  !insertmacro OrcaOpaqueCtrl $OrcaCard2Bg
  !insertmacro OrcaInset1px $OrcaCard2Border $OrcaCard2Bg $MultiUser.InstallModePage

  ${NSD_CreateLabel} 11u 61u 14u 16u "●"
  Pop $OrcaCard2Dot
  !insertmacro OrcaOpaqueCtrl $OrcaCard2Dot
  SendMessage $OrcaCard2Dot ${WM_SETFONT} $OrcaFontRadioDot 1

  ${NSD_CreateLabel} 28u 59u 262u 11u "$9"
  Pop $OrcaCard2Title
  !insertmacro OrcaOpaqueCtrl $OrcaCard2Title
  SendMessage $OrcaCard2Title ${WM_SETFONT} $OrcaFontBold 1

  ${NSD_CreateLabel} 28u 71u 262u 10u "${CARD2_SUB}"
  Pop $OrcaCard2Sub
  !insertmacro OrcaOpaqueCtrl $OrcaCard2Sub
  SendMessage $OrcaCard2Sub ${WM_SETFONT} $OrcaFontSub 1

  ; Bind click handlers across all parts of both option cards
  ${If} $HasTwoAvailableOptions == "1"
    ${NSD_OnClick} $OrcaCard1Border ${UN_PREFIX}OrcaClickAllUsers
    ${NSD_OnClick} $OrcaCard1Bg ${UN_PREFIX}OrcaClickAllUsers
    ${NSD_OnClick} $OrcaCard1Dot ${UN_PREFIX}OrcaClickAllUsers
    ${NSD_OnClick} $OrcaCard1Title ${UN_PREFIX}OrcaClickAllUsers
    ${NSD_OnClick} $OrcaCard1Sub ${UN_PREFIX}OrcaClickAllUsers

    ${NSD_OnClick} $OrcaCard2Border ${UN_PREFIX}OrcaClickCurrentUser
    ${NSD_OnClick} $OrcaCard2Bg ${UN_PREFIX}OrcaClickCurrentUser
    ${NSD_OnClick} $OrcaCard2Dot ${UN_PREFIX}OrcaClickCurrentUser
    ${NSD_OnClick} $OrcaCard2Title ${UN_PREFIX}OrcaClickCurrentUser
    ${NSD_OnClick} $OrcaCard2Sub ${UN_PREFIX}OrcaClickCurrentUser
  ${EndIf}

  ; ── Status Box at bottom ──
  ${NSD_CreateLabel} 0u 88u 300u 50u ""
  Pop $OrcaInfoBorder
  !insertmacro OrcaOpaqueCtrl $OrcaInfoBorder
  SetCtlColors $OrcaInfoBorder "2E2E2E" "2E2E2E"

  ${NSD_CreateLabel} 1u 89u 298u 48u ""
  Pop $OrcaInfoBg
  !insertmacro OrcaOpaqueCtrl $OrcaInfoBg
  SetCtlColors $OrcaInfoBg "0C0C0C" "0C0C0C"
  !insertmacro OrcaInset1px $OrcaInfoBorder $OrcaInfoBg $MultiUser.InstallModePage

  !insertmacro OrcaOpaqueCtrl $RadioButtonLabel1
  SendMessage $RadioButtonLabel1 ${WM_SETFONT} $OrcaFontSub 1
  SetCtlColors $RadioButtonLabel1 "9A9A9A" "0C0C0C"
  System::Call '*(i 0, i 0, i 0, i 0) p .r1'
  System::Call 'user32::GetWindowRect(p $OrcaInfoBg, p $1)'
  System::Call 'user32::MapWindowPoints(p 0, p $MultiUser.InstallModePage, p $1, i 2)'
  System::Call '*$1(i .r4, i .r5, i .r6, i .r7)'
  System::Free $1
  IntOp $6 $6 - $4 ; width = right - left
  IntOp $7 $7 - $5 ; height = bottom - top
  IntOp $4 $4 + 10 ; x = left + 10
  IntOp $5 $5 + 6  ; y = top + 6
  IntOp $6 $6 - 20 ; cx = width - 20
  IntOp $7 $7 - 12 ; cy = height - 12
  ; hWndInsertAfter = 1 (HWND_BOTTOM) places $RadioButtonLabel1 at the end of paint order (on top of $OrcaInfoBg)
  System::Call 'user32::SetWindowPos(p $RadioButtonLabel1, p 1, i $4, i $5, i $6, i $7, i 0x0010)'

  !insertmacro OrcaUpdateInstallModeCards
  !insertmacro OrcaStyleNavButtons
!macroend

; ─── Shared InstFiles Page Styler ────────────────────────────────────────────
!macro OrcaStyleInstFilesPage
  SetCtlColors $mui.InstFilesPage "FFFFFF" "000000"

  SetCtlColors $mui.InstFilesPage.Text "FFFFFF" "000000"
  SendMessage $mui.InstFilesPage.Text ${WM_SETFONT} $OrcaFontBold 1

  ; Monochrome white-on-dark progress bar (#FFFFFF fill on #1A1A1A track)
  System::Call 'uxtheme::SetWindowTheme(p $mui.InstFilesPage.ProgressBar, w "", w "")'
  System::Call 'user32::GetWindowLong(p $mui.InstFilesPage.ProgressBar, i -20) i .r0'
  IntOp $0 $0 & 0xFFFDFFFF ; strip WS_EX_STATICEDGE
  System::Call 'user32::SetWindowLong(p $mui.InstFilesPage.ProgressBar, i -20, i $0)'
  System::Call 'user32::SetWindowPos(p $mui.InstFilesPage.ProgressBar, p 0, i 0, i 0, i 0, i 0, i 0x0037)'
  SendMessage $mui.InstFilesPage.ProgressBar 0x2001 0 0x001A1A1A ; PBM_SETBKCOLOR
  SendMessage $mui.InstFilesPage.ProgressBar 0x0409 0 0x00FFFFFF ; PBM_SETBARCOLOR

  System::Call 'uxtheme::SetWindowTheme(p $mui.InstFilesPage.ShowLogButton, w "DarkMode_Explorer", p 0)'
  SendMessage $mui.InstFilesPage.ShowLogButton ${WM_SETFONT} $OrcaFontSub 1
  !insertmacro OrcaMaskButtonBorder $mui.InstFilesPage.ShowLogButton $mui.InstFilesPage

  System::Call 'uxtheme::SetWindowTheme(p $mui.InstFilesPage.Log, w "DarkMode_Explorer", p 0)'

  !insertmacro OrcaStyleNavButtons
!macroend

!macro OrcaUpdateRunCard
  SendMessage $mui.FinishPage.Run ${BM_GETCHECK} 0 0 $0
  ${If} $0 == ${BST_CHECKED}
    SetCtlColors $OrcaRunBorder "FFFFFF" "FFFFFF"
    SetCtlColors $OrcaRunBg "1A1A1A" "1A1A1A"
    SetCtlColors $OrcaRunCheck "FFFFFF" "1A1A1A"
    SendMessage $OrcaRunCheck ${WM_SETTEXT} 0 "STR:■"
    SetCtlColors $OrcaRunLabel "FFFFFF" "1A1A1A"
  ${Else}
    SetCtlColors $OrcaRunBorder "2E2E2E" "2E2E2E"
    SetCtlColors $OrcaRunBg "0C0C0C" "0C0C0C"
    SetCtlColors $OrcaRunCheck "6E6E6E" "0C0C0C"
    SendMessage $OrcaRunCheck ${WM_SETTEXT} 0 "STR:□"
    SetCtlColors $OrcaRunLabel "CCCCCC" "0C0C0C"
  ${EndIf}
  System::Call 'user32::RedrawWindow(p $mui.FinishPage, p 0, p 0, i 0x0585)'
!macroend

; ─── Page Sequence Hooks for assistedInstaller.nsh ───────────────────────────
!ifndef BUILD_UNINSTALLER

!macro customWelcomePage
  !insertmacro skipPageIfUpdated
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW OrcaWelcomeShow
  !insertmacro MUI_PAGE_WELCOME

  !ifndef INSTALL_MODE_PER_ALL_USERS
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW OrcaInstallModeShow
    !insertmacro PAGE_INSTALL_MODE
  !endif

  !ifdef allowToChangeInstallationDirectory
    !include StrContains.nsh

    !insertmacro skipPageIfUpdated
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW OrcaDirectoryShow
    !insertmacro MUI_PAGE_DIRECTORY

    Function instFilesPre
      ${StrContains} $0 "${APP_FILENAME}" $INSTDIR
      ${If} $0 == ""
        StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
      ${EndIf}
    FunctionEnd

    !undef allowToChangeInstallationDirectory
  !endif

  !define INSTALL_MODE_PER_ALL_USERS
!macroend

!macro customPageAfterChangeDir
  !ifdef INSTALL_MODE_PER_ALL_USERS
    !undef INSTALL_MODE_PER_ALL_USERS
  !endif
  !define allowToChangeInstallationDirectory
  !define MUI_PAGE_CUSTOMFUNCTION_PRE instFilesPre
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW OrcaInstFilesShow
  !define MUI_PAGE_HEADER_TEXT "$OrcaInstHeader"
  !define MUI_PAGE_HEADER_SUBTEXT "$OrcaInstSub"
  !define MUI_INSTFILESPAGE_FINISHHEADER_TEXT "$OrcaDoneHeader"
  !define MUI_INSTFILESPAGE_FINISHHEADER_SUBTEXT "$OrcaDoneSub"
!macroend

; Every shortcut that exists after the install is deleted and made again from scratch, so a stale
; target, icon or taskbar identity from the previous copy never survives a reinstall.
!macro customInstall
  !ifndef DO_NOT_CREATE_DESKTOP_SHORTCUT
    ${If} ${FileExists} "$newDesktopLink"
      Delete "$newDesktopLink"
      CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      ClearErrors
      WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
    ${EndIf}
  !endif
  !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
    ${If} ${FileExists} "$newStartMenuLink"
      Delete "$newStartMenuLink"
      CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      ClearErrors
      WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
    ${EndIf}
  !endif
  System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
!macroend

!macro customFinishPage
  !ifndef HIDE_RUN_AFTER_FINISH
    Function StartApp
      ${If} ${isUpdated}
        StrCpy $1 "--updated --from-setup"
      ${Else}
        StrCpy $1 "--from-setup"
      ${EndIf}
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
    FunctionEnd

    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !endif
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW OrcaFinishShow
  !insertmacro MUI_PAGE_FINISH
!macroend

!else ; BUILD_UNINSTALLER

!macro customUnWelcomePage
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.OrcaWelcomeShow
  !insertmacro MUI_UNPAGE_WELCOME

  !ifndef INSTALL_MODE_PER_ALL_USERS
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.OrcaInstallModeShow
    !insertmacro PAGE_INSTALL_MODE
  !endif

  !define INSTALL_MODE_PER_ALL_USERS
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.OrcaInstFilesShow
!macroend

!macro customUninstallPage
  !ifdef INSTALL_MODE_PER_ALL_USERS
    !undef INSTALL_MODE_PER_ALL_USERS
  !endif
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.OrcaFinishShow
!macroend

; Runs after electron-builder's own uninstall section. Leaves nothing behind: the install folder
; (with "Uninstall OrcaPlayer.exe") and the temp copy NSIS ran this uninstaller from
; (%TEMP%\~nsu*.tmp\Un_*.exe) are removed by a hidden cmd once this process has exited,
; retrying every second for up to 30 s. Skipped when an update runs the old uninstaller.
!macro customUnInstallSection
  Section "un.OrcaRemoveLeftovers"
    ${ifNot} ${isUpdated}
      SetOutPath $TEMP
      RMDir /r $INSTDIR
      ${If} $EXEDIR != $INSTDIR
      ${AndIf} ${FileExists} "$EXEDIR\Un_*.exe"
        ExecShell "" "$SYSDIR\cmd.exe" '/d /c for /l %i in (1,1,30) do @(ping 127.0.0.1 -n 2 >nul & rmdir /s /q "$INSTDIR" 2>nul & rmdir /s /q "$EXEDIR" 2>nul & if not exist "$INSTDIR" if not exist "$EXEDIR" exit)' SW_HIDE
      ${ElseIf} ${FileExists} "$INSTDIR\*.*"
        ExecShell "" "$SYSDIR\cmd.exe" '/d /c for /l %i in (1,1,30) do @(ping 127.0.0.1 -n 2 >nul & rmdir /s /q "$INSTDIR" 2>nul & if not exist "$INSTDIR" exit)' SW_HIDE
      ${EndIf}
    ${endIf}
  SectionEnd
!macroend

!endif ; BUILD_UNINSTALLER

; ─── customHeader: Expanded after MUI2.nsh and all page declarations ─────────
; Window title says Reinstall when OrcaPlayer is already installed (NSIS resets it on every page)
!macro OrcaReinstallCaption
  ${If} $OrcaIsReinstall == "1"
    SendMessage $HWNDPARENT ${WM_SETTEXT} 0 "STR:OrcaPlayer Reinstall"
  ${EndIf}
!macroend

!macro customHeader

Function OrcaGuiInit
  !insertmacro OrcaInitOuterWindow
  !ifndef BUILD_UNINSTALLER
    Call OrcaDetectReinstall
    !insertmacro OrcaReinstallCaption
  !endif
FunctionEnd

!ifndef BUILD_UNINSTALLER

; An existing install (registered by a previous setup, with its exe still there) makes this a reinstall
Function OrcaDetectReinstall
  StrCpy $OrcaIsReinstall "0"
  ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $0 != ""
  ${AndIf} ${FileExists} "$0\${APP_EXECUTABLE_FILENAME}"
    StrCpy $OrcaIsReinstall "1"
  ${EndIf}
  ReadRegStr $0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $0 != ""
  ${AndIf} ${FileExists} "$0\${APP_EXECUTABLE_FILENAME}"
    StrCpy $OrcaIsReinstall "1"
  ${EndIf}

  ${If} $OrcaIsReinstall == "1"
    StrCpy $OrcaInstHeader "Reinstalling"
    StrCpy $OrcaInstSub "Please wait while OrcaPlayer is being reinstalled."
    StrCpy $OrcaDoneHeader "Reinstallation Complete"
    StrCpy $OrcaDoneSub "OrcaPlayer was reinstalled successfully."
  ${Else}
    StrCpy $OrcaInstHeader "Installing"
    StrCpy $OrcaInstSub "Please wait while OrcaPlayer is being installed."
    StrCpy $OrcaDoneHeader "Installation Complete"
    StrCpy $OrcaDoneSub "Setup was completed successfully."
  ${EndIf}
FunctionEnd

Function OrcaWelcomeShow
  !insertmacro OrcaReinstallCaption
  SetCtlColors $mui.WelcomePage "FFFFFF" "000000"

  ; Hide and banish default title/text off-screen so MUI never restores them on Back/Next navigation
  ShowWindow $mui.WelcomePage.Title ${SW_HIDE}
  ShowWindow $mui.WelcomePage.Text ${SW_HIDE}
  System::Call 'user32::SetWindowPos(p $mui.WelcomePage.Title, p 0, i -2000, i -2000, i 0, i 0, i 0x0014)'
  System::Call 'user32::SetWindowPos(p $mui.WelcomePage.Text, p 0, i -2000, i -2000, i 0, i 0, i 0x0014)'

  ; Clear any UAC shield on Next button that might remain from Install Mode page
  GetDlgItem $0 $HWNDPARENT 1
  EnableWindow $0 1
  ShowWindow $0 ${SW_SHOW}
  SendMessage $0 0x160C 0 0 ; BCM_SETSHIELD = 0x160C

  ; Ensure Cancel button is enabled and visible
  GetDlgItem $0 $HWNDPARENT 2
  EnableWindow $0 1
  ShowWindow $0 ${SW_SHOW}

  ; Disable Back button on Welcome page
  GetDlgItem $0 $HWNDPARENT 3
  EnableWindow $0 0

  StrCpy $1 "Welcome to OrcaPlayer"
  ${If} $OrcaIsReinstall == "1"
    StrCpy $1 "Reinstall OrcaPlayer"
  ${EndIf}
  ${NSD_CreateLabel} 120u 14u 196u 20u "$1"
  Pop $0
  !insertmacro OrcaOpaqueCtrl $0
  SendMessage $0 ${WM_SETFONT} $OrcaFontHero 1
  SetCtlColors $0 "FFFFFF" "000000"

  ${NSD_CreateLabel} 120u 38u 196u 24u "A black and white media player that plays almost anything, with an interface anyone can read."
  Pop $0
  !insertmacro OrcaOpaqueCtrl $0
  SendMessage $0 ${WM_SETFONT} $OrcaFontSub 1
  SetCtlColors $0 "9A9A9A" "000000"

  !insertmacro OrcaWelcomeFeatureCard 68 69 72 83 "Plays almost anything" "Direct playback, remuxing, and live transcode."
  !insertmacro OrcaWelcomeFeatureCard 101 102 105 116 "Built-in audio && subtitle tools" "10-band EQ, 200% volume boost, && subtitle sync."
  !insertmacro OrcaWelcomeFeatureCard 134 135 138 149 "Pure black && white interface" "High-contrast controls built for readability."

  StrCpy $1 "Click Next to configure your installation."
  ${If} $OrcaIsReinstall == "1"
    StrCpy $1 "Click Next to reinstall OrcaPlayer."
  ${EndIf}
  ${NSD_CreateLabel} 120u 171u 196u 12u "$1"
  Pop $0
  !insertmacro OrcaOpaqueCtrl $0
  SendMessage $0 ${WM_SETFONT} $OrcaFontSub 1
  SetCtlColors $0 "6E6E6E" "000000"

  !insertmacro OrcaStyleNavButtons

  System::Call 'user32::RedrawWindow(p $mui.WelcomePage, p 0, p 0, i 0x0585)'
FunctionEnd

Function OrcaClickAllUsers
  Pop $0
  SendMessage $MultiUser.InstallModePage.AllUsers ${BM_SETCHECK} ${BST_CHECKED} 0
  SendMessage $MultiUser.InstallModePage.CurrentUser ${BM_SETCHECK} ${BST_UNCHECKED} 0
  Push $MultiUser.InstallModePage.AllUsers
  Call InstModeChange
  !insertmacro OrcaUpdateInstallModeCards
FunctionEnd

Function OrcaClickCurrentUser
  Pop $0
  SendMessage $MultiUser.InstallModePage.CurrentUser ${BM_SETCHECK} ${BST_CHECKED} 0
  SendMessage $MultiUser.InstallModePage.AllUsers ${BM_SETCHECK} ${BST_UNCHECKED} 0
  Push $MultiUser.InstallModePage.CurrentUser
  Call InstModeChange
  !insertmacro OrcaUpdateInstallModeCards
FunctionEnd

Function OrcaInstallModeShow
  !insertmacro OrcaReinstallCaption
  !insertmacro OrcaBuildInstallModePage "" \
    "Installs to Program Files for every account on this PC." \
    "Installs to your personal user folder (no admin required)."
FunctionEnd

Function OrcaDirectoryShow
  SetCtlColors $mui.DirectoryPage "FFFFFF" "000000"
  !insertmacro OrcaReinstallCaption

  ; The Install button says Reinstall when OrcaPlayer is already there
  ${If} $OrcaIsReinstall == "1"
    GetDlgItem $0 $HWNDPARENT 1
    SendMessage $0 ${WM_SETTEXT} 0 "STR:Reinstall"
  ${EndIf}

  ; Ensure navigation buttons are enabled and visible
  GetDlgItem $0 $HWNDPARENT 1
  EnableWindow $0 1
  ShowWindow $0 ${SW_SHOW}

  GetDlgItem $0 $HWNDPARENT 2
  EnableWindow $0 1
  ShowWindow $0 ${SW_SHOW}

  GetDlgItem $0 $HWNDPARENT 3
  EnableWindow $0 1
  ShowWindow $0 ${SW_SHOW}

  !insertmacro OrcaOpaqueCtrl $mui.DirectoryPage.Text
  SetCtlColors $mui.DirectoryPage.Text "9A9A9A" "000000"
  SendMessage $mui.DirectoryPage.Text ${WM_SETFONT} $OrcaFontSub 1

  System::Call 'uxtheme::SetWindowTheme(p $mui.DirectoryPage.DirectoryBox, w "", w "")'
  SetCtlColors $mui.DirectoryPage.DirectoryBox "FFFFFF" "000000"
  SendMessage $mui.DirectoryPage.DirectoryBox ${WM_SETFONT} $OrcaFontBold 1

  System::Call 'user32::GetWindowLong(p $mui.DirectoryPage.Directory, i -20) i .r0'
  IntOp $0 $0 & 0xFFFFFDFF
  System::Call 'user32::SetWindowLong(p $mui.DirectoryPage.Directory, i -20, i $0)'
  System::Call 'user32::GetWindowLong(p $mui.DirectoryPage.Directory, i -16) i .r0'
  IntOp $0 $0 | 0x00800000
  System::Call 'user32::SetWindowLong(p $mui.DirectoryPage.Directory, i -16, i $0)'
  System::Call 'user32::SetWindowPos(p $mui.DirectoryPage.Directory, p 0, i 0, i 0, i 0, i 0, i 0x0037)'
  SetCtlColors $mui.DirectoryPage.Directory "FFFFFF" "1A1A1A"
  SendMessage $mui.DirectoryPage.Directory ${WM_SETFONT} $OrcaFontSub 1
  ; Collapse initial blue text selection on the path input and focus Install button
  SendMessage $mui.DirectoryPage.Directory 0x00B1 -1 -1
  GetDlgItem $0 $HWNDPARENT 1
  SendMessage $HWNDPARENT 0x0028 $0 1 ; WM_NEXTDLGCTL to Install button

  System::Call 'uxtheme::SetWindowTheme(p $mui.DirectoryPage.BrowseButton, w "DarkMode_Explorer", p 0)'
  SendMessage $mui.DirectoryPage.BrowseButton ${WM_SETFONT} $OrcaFontSub 1
  !insertmacro OrcaMaskButtonBorder $mui.DirectoryPage.BrowseButton $mui.DirectoryPage

  ; No "Space required / Space available" lines on this page
  ShowWindow $mui.DirectoryPage.SpaceRequired ${SW_HIDE}
  ShowWindow $mui.DirectoryPage.SpaceAvailable ${SW_HIDE}

  !insertmacro OrcaStyleNavButtons

  System::Call 'user32::RedrawWindow(p $mui.DirectoryPage, p 0, p 0, i 0x0585)'
FunctionEnd

Function OrcaInstFilesShow
  !insertmacro OrcaReinstallCaption
  !insertmacro OrcaStyleInstFilesPage
FunctionEnd

Function OrcaToggleRunCard
  Pop $0
  SendMessage $mui.FinishPage.Run ${BM_GETCHECK} 0 0 $1
  ${If} $1 == ${BST_CHECKED}
    SendMessage $mui.FinishPage.Run ${BM_SETCHECK} ${BST_UNCHECKED} 0
  ${Else}
    SendMessage $mui.FinishPage.Run ${BM_SETCHECK} ${BST_CHECKED} 0
  ${EndIf}
  !insertmacro OrcaUpdateRunCard
FunctionEnd

Function OrcaFinishShow
  SetCtlColors $mui.FinishPage "FFFFFF" "000000"
  !insertmacro OrcaReinstallCaption
  ${If} $OrcaIsReinstall == "1"
    SendMessage $mui.FinishPage.Title ${WM_SETTEXT} 0 "STR:OrcaPlayer Reinstalled"
    SendMessage $mui.FinishPage.Text ${WM_SETTEXT} 0 "STR:OrcaPlayer has been reinstalled on your computer.$\r$\n$\r$\nClick Finish to close Setup."
  ${EndIf}

  !insertmacro OrcaStyleNavButtons

  !insertmacro OrcaOpaqueCtrl $mui.FinishPage.Title
  SendMessage $mui.FinishPage.Title ${WM_SETFONT} $OrcaFontHero 1
  SetCtlColors $mui.FinishPage.Title "FFFFFF" "000000"

  !insertmacro OrcaOpaqueCtrl $mui.FinishPage.Text
  SendMessage $mui.FinishPage.Text ${WM_SETFONT} $OrcaFontSub 1
  SetCtlColors $mui.FinishPage.Text "9A9A9A" "000000"

  !ifndef HIDE_RUN_AFTER_FINISH
    ShowWindow $mui.FinishPage.Run ${SW_HIDE}

    ${NSD_CreateLabel} 120u 95u 196u 32u ""
    Pop $OrcaRunBorder
    !insertmacro OrcaOpaqueCtrl $OrcaRunBorder

    ${NSD_CreateLabel} 121u 96u 194u 30u ""
    Pop $OrcaRunBg
    !insertmacro OrcaOpaqueCtrl $OrcaRunBg
    !insertmacro OrcaInset1px $OrcaRunBorder $OrcaRunBg $mui.FinishPage

    ${NSD_CreateLabel} 131u 104u 14u 14u "■"
    Pop $OrcaRunCheck
    !insertmacro OrcaOpaqueCtrl $OrcaRunCheck
    SendMessage $OrcaRunCheck ${WM_SETFONT} $OrcaFontRadioDot 1

    ${NSD_CreateLabel} 148u 105u 158u 14u "Launch OrcaPlayer now"
    Pop $OrcaRunLabel
    !insertmacro OrcaOpaqueCtrl $OrcaRunLabel
    SendMessage $OrcaRunLabel ${WM_SETFONT} $OrcaFontBold 1

    ${NSD_OnClick} $OrcaRunBorder OrcaToggleRunCard
    ${NSD_OnClick} $OrcaRunBg OrcaToggleRunCard
    ${NSD_OnClick} $OrcaRunCheck OrcaToggleRunCard
    ${NSD_OnClick} $OrcaRunLabel OrcaToggleRunCard

    !insertmacro OrcaUpdateRunCard
  !endif
FunctionEnd

!else ; BUILD_UNINSTALLER

Function un.OrcaGuiInit
  !insertmacro OrcaInitOuterWindow
FunctionEnd

Function un.OrcaWelcomeShow
  SetCtlColors $mui.WelcomePage "FFFFFF" "000000"

  ShowWindow $mui.WelcomePage.Title ${SW_HIDE}
  ShowWindow $mui.WelcomePage.Text ${SW_HIDE}
  System::Call 'user32::SetWindowPos(p $mui.WelcomePage.Title, p 0, i -2000, i -2000, i 0, i 0, i 0x0014)'
  System::Call 'user32::SetWindowPos(p $mui.WelcomePage.Text, p 0, i -2000, i -2000, i 0, i 0, i 0x0014)'

  GetDlgItem $0 $HWNDPARENT 1
  EnableWindow $0 1
  ShowWindow $0 ${SW_SHOW}

  GetDlgItem $0 $HWNDPARENT 2
  EnableWindow $0 1
  ShowWindow $0 ${SW_SHOW}

  GetDlgItem $0 $HWNDPARENT 3
  EnableWindow $0 0

  ; The hero font wraps "Welcome to OrcaPlayer Uninstall" onto two lines, which the default
  ; MUI title control is too short to fit. Re-create title/text with room for a 2-line title.
  !insertmacro OrcaRelayoutTitleText $mui.WelcomePage.Title $mui.WelcomePage.Text
  !insertmacro OrcaStyleNavButtons
  System::Call 'user32::RedrawWindow(p $mui.WelcomePage, p 0, p 0, i 0x0585)'
FunctionEnd

Function un.OrcaClickAllUsers
  Pop $0
  SendMessage $MultiUser.InstallModePage.AllUsers ${BM_SETCHECK} ${BST_CHECKED} 0
  SendMessage $MultiUser.InstallModePage.CurrentUser ${BM_SETCHECK} ${BST_UNCHECKED} 0
  Push $MultiUser.InstallModePage.AllUsers
  Call un.InstModeChange
  !insertmacro OrcaUpdateInstallModeCards
FunctionEnd

Function un.OrcaClickCurrentUser
  Pop $0
  SendMessage $MultiUser.InstallModePage.CurrentUser ${BM_SETCHECK} ${BST_CHECKED} 0
  SendMessage $MultiUser.InstallModePage.AllUsers ${BM_SETCHECK} ${BST_UNCHECKED} 0
  Push $MultiUser.InstallModePage.CurrentUser
  Call un.InstModeChange
  !insertmacro OrcaUpdateInstallModeCards
FunctionEnd

Function un.OrcaInstallModeShow
  !insertmacro OrcaBuildInstallModePage "un." \
    "Removes the machine-wide installation from Program Files." \
    "Removes the personal installation from your user folder."
FunctionEnd

Function un.OrcaInstFilesShow
  !insertmacro OrcaStyleInstFilesPage
FunctionEnd

Function un.OrcaFinishShow
  SetCtlColors $mui.FinishPage "FFFFFF" "000000"
  ; "Completing OrcaPlayer Uninstall" also wraps to two lines in the hero font
  !insertmacro OrcaRelayoutTitleText $mui.FinishPage.Title $mui.FinishPage.Text
  !insertmacro OrcaStyleNavButtons
  System::Call 'user32::RedrawWindow(p $mui.FinishPage, p 0, p 0, i 0x0585)'
FunctionEnd

!endif ; BUILD_UNINSTALLER

!macroend ; customHeader
