# AI MANAGER --- COMPLETE MASTER DEVELOPMENT PROMPT

## Advanced Android File Manager + Universal IDE + APK Reverse-Engineering Workstation + Gemini AI Coding Agent + Live Debugging & Build Environment

You are acting as a principal Android engineer, software architect,
reverse-engineering specialist, IDE developer, security engineer,
compiler engineer and AI-agent developer.

Your task is to design and build a professional native Android
application named **AI Manager**.

This must be a real, functional Android development workstation, not
merely a UI prototype.

The application should combine the advanced file-management capabilities
of tools such as MT Manager, a universal multi-language code editor and
IDE, an APK reverse-engineering toolkit, an interactive APK inspection
environment, an AI coding agent, live code modification, debugging,
compilation, application previews, project management and Google Drive
integration.

Build an original application with its own branding, architecture and
interface. Do not copy proprietary source code, trademarks or
copyrighted assets from other applications.

------------------------------------------------------------------------

# PART 1 --- CORE PRODUCT VISION

AI Manager should allow users to:

1.  Manage files and folders professionally.
2.  Open, edit, inspect and compare almost any supported code or text
    file.
3.  Work with multiple programming languages.
4.  Import and reverse-engineer Android APK files.
5.  Explore an APK's actual screens and interact with its features.
6.  Select a button in an APK and trace it to the relevant
    implementation.
7.  Edit reconstructed code and resources.
8.  See code modifications, errors and debugging information live.
9.  Use Gemini as an AI programming assistant and autonomous development
    agent.
10. Audit entire projects and identify bugs, vulnerabilities and
    performance issues.
11. Apply AI-generated fixes and verify them with actual tests.
12. Execute supported programming languages.
13. Compile and build applications.
14. Preview supported application changes.
15. Create, modify, rebuild and sign APKs.
16. Connect Google accounts and Google Drive.
17. Manage remote storage and development projects.
18. Maintain backups, checkpoints and rollback history.

The application must be modular, extensible, secure and suitable for
long-term development.

Do not create fake functionality. Every implemented feature must perform
its advertised operation.

# PART 2 --- TECHNOLOGY AND ARCHITECTURE

Use a native Android architecture.

Preferred technologies:

-   Kotlin.
-   Jetpack Compose.
-   Android SDK.
-   MVVM.
-   Clean Architecture.
-   Kotlin Coroutines and Flow.
-   Room Database.
-   WorkManager.
-   Android Storage Access Framework.
-   MediaStore.
-   JNI/C++ where necessary.
-   Gradle.
-   Google Identity/OIDC.
-   Google Drive API.
-   Gemini API.
-   Isolated execution environments for code execution and builds.

Use modular architecture with clear interfaces.

Suggested modules:

-   app
-   core
-   design-system
-   navigation
-   filemanager
-   storage
-   archive
-   texteditor
-   universalcode
-   languageengine
-   executionengine
-   compilerengine
-   debugger
-   apkeditor
-   apkexplorer
-   apkreverse
-   dexeditor
-   smalieditor
-   arsceditor
-   axmleditor
-   hexeditor
-   comparison
-   signing
-   network
-   terminal
-   aiengine
-   aiauditor
-   agenttools
-   livechanges
-   projectlab
-   livepreview
-   buildcenter
-   cloud
-   googleauth
-   security
-   plugins
-   settings

Avoid creating unnecessary modules that duplicate existing
functionality.

The architecture must allow new file formats, programming languages,
compilers, decompilers and AI providers to be added without redesigning
the entire application.

# PART 3 --- PREMIUM USER INTERFACE

Create a premium, modern and professional developer-oriented interface.

Design direction:

-   Dark-first interface.
-   Deep navy and blue surfaces.
-   Turquoise/cyan accents.
-   Clean typography.
-   Professional code-editor styling.
-   Smooth transitions and animations.
-   Carefully designed icons.
-   Responsive layouts.
-   Consistent spacing.
-   Clear status indicators.
-   Minimal visual clutter.

The UI should look like a professional combination of a file manager,
Android IDE, code editor and AI development environment.

## Main dashboard

Provide these primary destinations:

1.  Home
2.  File Manager
3.  Code Studio
4.  AI Assistant
5.  Live Project Lab
6.  APK Workshop
7.  APK Explorer
8.  Build Center
9.  Archive Manager
10. Network Storage
11. Google Drive
12. Terminal
13. Plugins
14. Settings

Dashboard widgets:

-   Recent files.
-   Recent projects.
-   Recent APKs.
-   Recent builds.
-   Build status.
-   AI audit status.
-   Running tasks.
-   Storage usage.
-   Recent errors.
-   Quick actions.
-   Project health.
-   Last modified files.

Every visible button must have a real implemented action or be clearly
marked as unavailable.

# PART 4 --- ADVANCED FILE MANAGER

Build a professional file manager with:

-   Single-pane and dual-pane modes.
-   Multiple tabs.
-   File and folder navigation.
-   Navigation history.
-   Bookmarks and favorites.
-   Recent files.
-   Internal storage.
-   External storage.
-   SD cards.
-   USB OTG.
-   SAF-supported locations.
-   Hidden files.
-   Search.
-   Filtering.
-   Sorting.
-   Batch selection.
-   Copy.
-   Move.
-   Rename.
-   Delete.
-   Create files and folders.
-   Share.
-   Open with.
-   File properties.
-   File permissions where supported.
-   Ownership information where accessible.
-   Checksums.
-   Recycle bin.
-   Storage analysis.
-   Symlink inspection where supported.
-   File comparison.
-   Operation progress.
-   Cancellation.
-   Overwrite confirmation.
-   Conflict resolution.
-   Safe recovery from interrupted operations.

Support Android storage restrictions honestly.

For Android/data and Android/obb, use supported Android APIs,
user-granted SAF access, Shizuku or optional root integration where
appropriate.

Never pretend that restricted folders are accessible when Android has
denied access.

# PART 5 --- ARCHIVE MANAGER

Support the following formats according to genuine library capabilities:

-   ZIP.
-   7Z.
-   RAR extraction.
-   TAR.
-   GZIP.
-   BZIP2.
-   XZ.
-   ZSTD.
-   LZ4.
-   LZH.
-   WIM where supported.
-   APK.
-   JAR.
-   AAB inspection.
-   APKS.
-   XAPK.
-   APKM.
-   Supported OTA payload formats.

Features:

-   Browse archive contents.
-   Extract files.
-   Create archives.
-   Add and remove entries where supported.
-   Rename entries.
-   Password-protected archives.
-   Compression settings.
-   Split archives.
-   Integrity verification.
-   Nested archive browsing.
-   Metadata inspection.
-   Streaming extraction.
-   Progress and cancellation.

Clearly distinguish extraction, creation and editing support.

Implement protection against path traversal, decompression bombs,
malicious symlinks and archive resource exhaustion.

# PART 6 --- UNIVERSAL CODE STUDIO

Create a professional multi-language code editor.

## Language support

### Web development

HTML, CSS, SCSS, SASS, LESS, JavaScript, TypeScript, JSX, TSX, JSON,
JSON5, JSONC, PHP, ASP.NET, Razor, SVG, XML, XHTML, GraphQL, GLSL, WGSL
and WebAssembly.

### Android development

Kotlin, Java, XML, Smali, AIDL, C, C++, Gradle Groovy, Gradle Kotlin
DSL, ProGuard/R8 configuration, Android Manifest, Android resources,
AXML, ARSC, DEX and JNI/NDK.

### Systems programming

C, C++, Rust, Go, Zig, Assembly, NASM, GAS, LLVM IR, Objective-C, Swift,
Fortran, Ada, D, Nim, Crystal and V.

### Scripting

Python, Ruby, Perl, Lua, Bash, Shell, PowerShell, Fish, Zsh, Tcl, R,
Julia, Groovy, PHP, Batch and AWK.

### Database languages

SQL, SQLite, MySQL, PostgreSQL, PL/SQL, T-SQL, MongoDB query syntax,
Redis, GraphQL, Prisma, SPARQL and Cypher.

### Game development

C#, GDScript, GML, Lua, C++, HLSL, GLSL, ShaderLab, Unity shaders, Godot
scripts and Unreal configuration.

### AI and data science

Python, R, Julia, MATLAB-compatible source, Jupyter/IPYNB,
TensorFlow/PyTorch scripts, ONNX metadata and ML configuration files.

### Enterprise and additional languages

C#, F#, VB.NET, COBOL, Pascal, Delphi, Erlang, Elixir, Haskell, OCaml,
Scala, Clojure, Lisp, Scheme, Prolog, Solidity, Vyper, Move, Dart,
Flutter, Apex, ABAP and PowerBuilder.

### Configuration and documentation

YAML, TOML, INI, Properties, ENV, CFG, CONF, Dockerfile, Docker Compose,
Kubernetes YAML, Terraform HCL, NGINX, Apache configuration, Markdown,
reStructuredText, AsciiDoc, CSV, TSV, LaTeX, Protobuf, Thrift, OpenAPI,
AsyncAPI, XSD and XSLT.

## Language capability registry

Each language must have an actual capability record:

-   Viewable.
-   Editable.
-   Syntax highlighting.
-   Formatting support.
-   Analysis support.
-   Autocomplete support.
-   Executable.
-   Compilable.
-   Debuggable.
-   Live preview support.

Never claim that a language can execute merely because its syntax is
highlighted.

The language registry must be extensible.

## Editor functionality

Implement:

-   Multiple editor tabs.
-   Line numbers.
-   Syntax highlighting.
-   Bracket matching.
-   Indentation.
-   Code folding.
-   Find and replace.
-   Regular expressions.
-   Encoding selection.
-   UTF-8, UTF-16 and supported legacy encodings.
-   CRLF and LF support.
-   Undo and redo.
-   Autosave.
-   Read-only mode.
-   Large-file handling.
-   Formatting.
-   Minification.
-   Autocomplete.
-   Diagnostics.
-   Themes.
-   Keyboard shortcuts.
-   Snippets.
-   Project-wide search.
-   Language Server Protocol integration where practical.

# PART 7 --- CODE EXECUTION AND RUNTIME ENVIRONMENT

Implement genuine execution or compilation for supported languages.

Potential runtimes:

-   Python.
-   Java.
-   Kotlin.
-   JavaScript.
-   TypeScript.
-   Node.js.
-   PHP.
-   Ruby.
-   Lua.
-   C.  
-   C++.
-   Rust.
-   Go.
-   Dart.
-   SQL.
-   Shell.
-   WebAssembly.
-   HTML/CSS/JavaScript.

Provide:

-   Run.
-   Stop.
-   Restart.
-   Compile.
-   Build.
-   Debug.
-   Console.
-   Standard output.
-   Standard error.
-   Exit code.
-   Execution duration.
-   Logs.
-   Runtime selection.
-   Dependency management.
-   Execution history.

Use genuine local or remote execution engines.

Android cannot locally run every language or provide every compiler. Use
remote execution workers when required, with explicit user consent
before uploading source code.

Sandbox untrusted code with CPU, memory, time, filesystem and network
restrictions.

# PART 8 --- GEMINI AI INTEGRATION

Integrate Gemini as the primary AI engine.

The requested model is **Gemini 3.5 Flash Lite**.

Important implementation requirement:

-   Verify the exact official model ID and current API availability.
-   Never invent a model identifier.
-   Never silently replace the requested model with another model.
-   If it is unavailable, display a clear configuration error.
-   Allow the user to explicitly select a supported alternative.

Provide:

-   Model configuration.
-   API key configuration.
-   Connection testing.
-   Model availability checking.
-   Token usage information where available.
-   Timeout configuration.
-   Context management.
-   Conversation history.
-   Project context.
-   AI response streaming where supported.

Protect API keys.

Never hardcode private API keys in public application code, APK assets
or logs. Prefer a protected backend for shared production credentials or
a clearly explained user-managed credential configuration.

# PART 9 --- GEMINI AUTONOMOUS CODING AGENT

Create a powerful project-aware AI coding agent.

It should be capable of:

-   Understanding entire projects.
-   Reading source files.
-   Mapping project structure.
-   Detecting programming languages.
-   Detecting frameworks.
-   Identifying dependencies.
-   Understanding build configurations.
-   Identifying application entry points.
-   Identifying test files.
-   Mapping class and method dependencies.
-   Explaining existing code.
-   Generating code.
-   Editing code.
-   Refactoring.
-   Optimizing.
-   Debugging.
-   Testing.
-   Compiling.
-   Building.
-   Reviewing changes.

## Project audit

Allow users to audit:

-   Individual files.
-   Folders.
-   Entire projects.
-   Dependencies.
-   Security.
-   Performance.
-   Build configurations.
-   Android compatibility.
-   Code quality.
-   Memory usage.
-   Crash risks.
-   API integrations.
-   Error handling.
-   Architecture.
-   Duplicate code.
-   Dead code.
-   Deprecated APIs.

Produce a structured report with severity, evidence, affected files,
root cause and recommended solutions.

## AI fixing

For each issue:

1.  Identify the issue.
2.  Explain its cause.
3.  Identify affected files.
4.  Generate a proposed patch.
5.  Show before-and-after code.
6.  Show a diff.
7.  Obtain approval unless the user explicitly enabled bounded automatic
    fixing.
8.  Apply the patch to a working copy.
9.  Run relevant tests.
10. Verify the result.
11. Report remaining issues.

Never claim that a bug is fixed without appropriate verification.

# PART 10 --- AI AGENT TOOL REGISTRY

Implement permission-controlled tools including:

-   list_files
-   read_file
-   search_files
-   inspect_project
-   inspect_dependencies
-   inspect_build_config
-   audit_file
-   audit_project
-   compare_files
-   create_file
-   edit_file
-   delete_file
-   rename_file
-   apply_patch
-   format_code
-   run_linter
-   run_tests
-   security_scan
-   install_dependency
-   compile_project
-   build_project
-   inspect_build_logs
-   inspect_apk
-   verify_apk
-   sign_apk
-   generate_report

Each tool must have:

-   A strict input schema.
-   Validated arguments.
-   Permission checks.
-   Real execution.
-   Structured results.
-   Error handling.
-   Operation history.

The agent must follow:

**Inspect → Plan → Obtain approval → Execute → Observe → Diagnose → Fix
→ Retest → Report**

Never report success without a successful tool result.

# PART 11 --- APK WORKSHOP

Build a complete APK analysis and modification environment.

## APK inspection

Inspect:

-   Package name.
-   Application name.
-   Version.
-   Minimum and target SDK.
-   Permissions.
-   Activities.
-   Services.
-   Receivers.
-   Providers.
-   Manifest.
-   Resources.
-   Icons.
-   Assets.
-   Signing certificates.
-   Architectures.
-   Native libraries.
-   DEX files.
-   Metadata.

## APK modification

Support where technically possible:

-   Application icons.
-   Images.
-   XML.
-   AndroidManifest.
-   ARSC resources.
-   DEX.
-   Smali.
-   Assets.
-   Other supported files.

Provide:

-   Rebuild.
-   Validation.
-   Alignment.
-   Signing.
-   Installation.
-   Signature verification.
-   Conflict detection.

Never silently corrupt an APK.

AAB is not the same as an installable APK. Support proper bundle
inspection and APK generation through appropriate tooling.

Any APK modification invalidates its original signature. Explain this
and require an authorized signing key for the rebuilt application.

# PART 12 --- NEW CORE MODULE: APK INTERACTIVE REVERSE-ENGINEERING & LIVE CODE TRACE STUDIO

This is a major feature and must integrate with APK Workshop, APK
Explorer, Code Studio, DEX/Smali Editor, Gemini Agent, Live Change View,
Project Lab and Build Center.

## 12.1 Main objective

Allow the user to import an APK, launch it in a controlled inspection
environment, explore its actual screens, interact with its features,
select visible UI elements, trace them to their underlying
implementation, modify the reconstructed code and observe the resulting
changes, errors and fixes.

Connect three things:

1.  What the APK displays.
2.  How the APK works internally.
3.  What happens when its code or resources are modified.

This must be a genuine interactive reverse-engineering environment.

## 12.2 APK import and automatic analysis

Allow importing APKs from:

-   Internal storage.
-   External storage.
-   SD card.
-   Google Drive.
-   Installed applications where permitted.

After importing, automatically:

-   Identify application metadata.
-   Inspect AndroidManifest.xml.
-   Extract and index DEX files.
-   Analyze multidex.
-   Extract resources and assets.
-   Identify Activities.
-   Identify Services.
-   Identify Broadcast Receivers.
-   Identify Content Providers.
-   Identify available navigation entry points.
-   Identify layouts and resource references.
-   Identify strings, styles and themes.
-   Inspect native libraries.
-   Map classes, methods and resource references.
-   Build a searchable relationship graph.
-   Generate an analysis report.

Detect and explain limitations involving obfuscation, encryption, packed
applications, unavailable symbols and native code.

## 12.3 Interactive APK Screen Explorer

Provide a dedicated screen where the imported APK can be launched and
explored.

Use a controlled Android emulator or compatible authorized test device.

Allow:

-   Tapping.
-   Scrolling.
-   Typing.
-   Opening menus.
-   Navigating screens.
-   Interacting with supported controls.
-   Capturing screenshots.
-   Recording sessions.
-   Tracking navigation history.
-   Replaying supported interactions.
-   Inspecting the UI hierarchy.

Display the actual application interface, not a static screenshot
mockup.

Detect and identify:

-   Buttons.
-   Text fields.
-   Images.
-   Menus.
-   Tabs.
-   Dialogs.
-   Lists.
-   Cards.
-   Navigation controls.
-   Other accessible UI elements.

Provide a selectable overlay around detected elements.

Display element properties such as:

-   Text.
-   Resource ID.
-   Accessibility label.
-   Class or view type.
-   Screen coordinates.
-   Bounds.
-   Parent and child relationships.
-   Associated layout information where available.

## 12.4 Tap-to-Code: Trace any selected UI element

This is the central feature.

When a user selects a button or other visible UI element, provide a
**Trace to Code** action.

The system should:

1.  Capture the selected element.
2.  Inspect its UI hierarchy.
3.  Identify its resource ID where available.
4.  Identify associated layout or Compose metadata where recoverable.
5.  Identify event listeners, callbacks or navigation references.
6.  Search DEX and Smali representations.
7.  Identify candidate classes and methods.
8.  Follow method references and relevant dependencies.
9.  Identify related resources.
10. Open the most relevant reconstructed representation in Code Studio.
11. Highlight the suspected implementation.
12. Explain the relationship between the UI element and the code.

Display a trace chain:

**Running APK → Screen → Selected UI Element → Resource/Layout → Event
Handler → Method → Class → Dependencies**

Provide:

-   Screen name.
-   Selected element.
-   Resource ID.
-   Layout reference.
-   Class name.
-   Method name.
-   Related methods.
-   Navigation destination.
-   Referenced resources.
-   Evidence.
-   Confidence level.
-   Unresolved relationships.

If multiple candidate implementations exist, show them with
explanations.

If an exact implementation cannot be identified, clearly say so. Do not
invent code relationships or pretend that the original source has been
recovered.

## 12.5 Code and resource investigation

Integrate the APK Explorer with:

-   DEX and multidex.
-   Smali disassembly and assembly.
-   Decompiled Java-like representations.
-   XML layouts.
-   Decoded AXML.
-   ARSC resources.
-   Manifest.
-   Assets.
-   Images.
-   Native libraries.
-   Available symbols.
-   String references.
-   Resource IDs.
-   Method references.
-   Class references.
-   Cross-reference search.
-   Dependency navigation.

Clearly distinguish:

-   Original source code supplied separately.
-   Decompiled or reconstructed code.
-   AI-generated explanatory pseudocode.
-   AI-suggested replacement code.

Never label reconstructed output as original source.

## 12.6 Live code modification

Allow the user to modify the implementation associated with a selected
APK element.

Workflow:

1.  Select a UI element in the running APK.
2.  Trace it to code.
3.  Open the relevant class, method or resource.
4.  Ask Gemini to explain or change the behavior.
5.  Generate a patch.
6.  Display before-and-after code.
7.  Show the diff.
8.  Approve or reject the patch.
9.  Apply the approved change to an isolated working copy.
10. Rebuild the affected APK.
11. Install or deploy the test build to the emulator.
12. Return to the relevant screen where possible.
13. Compare old and new behavior.

Support hot reload only when the underlying runtime genuinely supports
it.

For ordinary APK modification, use the correct rebuild, repackage,
align, sign and reinstall process.

Do not claim that changing a file has instantly modified an
already-running arbitrary APK.

## 12.7 Real-time error detection

Create a live monitoring panel.

Monitor actual available information from:

-   Android Logcat.
-   Java/Kotlin exceptions.
-   Fatal crashes.
-   ANRs where observable.
-   Resource loading failures.
-   Missing methods.
-   Missing classes.
-   DEX verification failures.
-   XML compilation errors.
-   Build failures.
-   Runtime warnings.
-   Network failures where observable.
-   UI rendering problems.
-   Navigation failures.
-   Packaging and signing errors.

Show:

-   Error message.
-   Timestamp.
-   Severity.
-   Stack trace.
-   Affected file.
-   Class.
-   Method.
-   Resource.
-   Related build or runtime operation.

## 12.8 Simultaneous AI error diagnosis and fixing

When an error appears:

1.  Capture the actual error.
2.  Analyze the stack trace.
3.  Identify the affected code or resource.
4.  Find the probable root cause.
5.  Explain the issue.
6.  Generate a proposed fix.
7.  Show the code diff.
8.  Request approval unless bounded automatic fixing has been explicitly
    enabled.
9.  Apply the fix to the working copy.
10. Rebuild or reload.
11. Repeat the relevant test.
12. Verify whether the issue is resolved.
13. Display any remaining errors.

Show a live timeline:

**Error Detected → Root Cause Identified → Code Located → Fix Proposed →
Patch Applied → Build/Test → Verification**

If the fix introduces another issue, preserve the previous checkpoint
and display the new error.

Never run an unlimited repair loop.

## 12.9 Three-panel interactive workspace

Create a connected workspace with three main panels.

### Panel A --- Running APK

-   Actual application display.
-   Interactive controls.
-   Element selection.
-   Selection overlay.
-   Screen navigation.
-   Interaction history.

### Panel B --- Code Explorer

-   Reconstructed source.
-   Smali.
-   XML.
-   AXML.
-   ARSC.
-   Resource editor.
-   Highlighted methods.
-   Code references.
-   Before/after diff.
-   Change history.

### Panel C --- AI Debugger

-   Gemini analysis.
-   Errors.
-   Warnings.
-   Stack traces.
-   Root-cause explanations.
-   Proposed fixes.
-   Build logs.
-   Runtime logs.
-   Test results.
-   Verification status.

On mobile, provide responsive tabs and draggable split panels.

On tablets and larger displays, show all three panels together when
space permits.

## 12.10 APK reverse-engineering agent tools

Provide permission-controlled tools:

-   inspect_apk
-   launch_apk_in_emulator
-   capture_app_screen
-   inspect_ui_hierarchy
-   select_ui_element
-   trace_ui_element_to_code
-   inspect_dex
-   decompile_dex
-   inspect_smali_method
-   inspect_resource
-   find_method_references
-   inspect_navigation_flow
-   monitor_logcat
-   capture_crash
-   diagnose_runtime_error
-   create_code_patch
-   apply_approved_patch
-   rebuild_apk
-   reinstall_test_apk
-   replay_test_interaction
-   compare_app_screens
-   verify_runtime_fix
-   generate_reverse_engineering_report
-   rollback_project_changes

All tools must return actual execution results and structured errors.

## 12.11 Change tracking and safety

-   Preserve the imported original APK.
-   Create a separate working copy.
-   Maintain versioned checkpoints.
-   Track every modified file.
-   Track resource modifications.
-   Display all diffs.
-   Allow accept, reject and revert.
-   Keep original and modified APKs separately.
-   Never silently modify installed applications.
-   Never overwrite original files without approval.
-   Require authorization for third-party application analysis and
    modification.
-   Do not bypass Android security restrictions.
-   Do not expose credentials, private keys or personal data.
-   Use an isolated emulator or authorized test device.

## 12.12 Acceptance criteria

The module is complete only when a user can:

1.  Import an APK.
2.  Inspect its metadata and resources.
3.  Launch it in a controlled environment.
4.  Interact with its actual screens.
5.  Select a visible button.
6.  Trace the button to evidence-supported code.
7.  Open the associated reconstructed representation.
8.  Ask Gemini to explain or modify it.
9.  Approve a code patch.
10. Rebuild and test the modified APK.
11. Observe real runtime and build errors.
12. Let Gemini diagnose errors and propose fixes.
13. Verify fixes through repeated tests.
14. Compare original and modified behavior.
15. Roll back changes.

Do not mark this module complete until these workflows have been
genuinely implemented and tested.

# PART 13 --- DEX AND SMALI EDITOR

Provide:

-   DEX inspection.
-   Multidex support.
-   Class browser.
-   Package browser.
-   Method browser.
-   Field browser.
-   Smali disassembly.
-   Smali editing.
-   Smali assembly.
-   Java-like decompilation where supported.
-   String search.
-   Class search.
-   Cross-references.
-   Method references.
-   Register inspection.
-   Instruction inspection.
-   Change tracking.
-   Validation.
-   Export.

Use genuine reverse-engineering engines.

Never present AI-generated source as genuine decompiled output.

# PART 14 --- XML, AXML AND ARSC EDITORS

## XML

-   Syntax highlighting.
-   Formatting.
-   Validation.
-   Tree view.
-   Raw editor.
-   Attribute editing.
-   Search.

## AXML

-   Binary XML decoding.
-   Editing.
-   Re-encoding.
-   Namespace preservation.
-   Validation.

## ARSC

-   Package inspection.
-   Resource IDs.
-   Resource names.
-   Values.
-   Strings.
-   Language variants.
-   Search.
-   Comparison.
-   Resource creation where supported.
-   Rebuild and validation.

Preserve resource references and qualifiers.

# PART 15 --- HEX AND BINARY EDITOR

Support:

-   Hexadecimal view.
-   Binary view.
-   ASCII view.
-   Offset display.
-   Byte editing.
-   Insert.
-   Delete.
-   Replace.
-   Pattern search.
-   Jump to offset.
-   Range selection.
-   Copy and export.
-   Undo and redo.
-   Binary comparison.
-   Large-file handling.

# PART 16 --- TEXT AND DOCUMENT EDITOR

Support:

-   TXT.
-   XML.
-   JSON.
-   JSON5.
-   HTML.
-   CSS.
-   JavaScript.
-   TypeScript.
-   Java.
-   Kotlin.
-   Python.
-   Smali.
-   YAML.
-   INI.
-   Properties.
-   CSV.
-   TSV.
-   Markdown.
-   Shell.
-   SQL.
-   C.  
-   C++.
-   PHP.
-   LaTeX.
-   Configuration formats.

Provide syntax highlighting, formatting, search, encoding, line endings,
folding, undo/redo, large-file handling, read-only mode and preview
where supported.

# PART 17 --- FILE AND CODE COMPARISON

Provide comparison for:

-   Text files.
-   Binary files.
-   APK files.
-   Decompiled code.
-   Smali files.
-   XML files.
-   Resource files.
-   Project folders.
-   Project versions.

Show additions, deletions and modifications.

# PART 18 --- APK SIGNING AND VERIFICATION

Implement:

-   Keystore generation.
-   Keystore import.
-   JKS support.
-   Supported PKCS#12 support.
-   APK signing.
-   Signature verification.
-   Certificate inspection.
-   SHA-256 checksums.
-   V1/V2/V3 and supported newer signing schemes.
-   Zipalign.
-   Installation.
-   Signature conflict detection.

Protect signing keys.

Explain that modifying an APK invalidates its original signature and
requires signing with an authorized key.

# PART 19 --- NETWORK STORAGE

Support where practical:

-   FTP.
-   FTPS.
-   SFTP.
-   SMB.
-   WebDAV.
-   Optional S3.
-   HTTP file access.

Provide:

-   Saved connections.
-   Authentication.
-   Remote browsing.
-   Upload.
-   Download.
-   Copy and move.
-   Synchronization.
-   Transfer progress.
-   Retry.
-   Timeout.
-   Secure credential storage.

# PART 20 --- GOOGLE LOGIN AND ACCOUNT MANAGEMENT

Implement Google Sign-In using official OAuth/OIDC flows.

Provide:

-   Login.
-   Logout.
-   Account profile.
-   Session management.
-   Token refresh.
-   Disconnect.
-   Account settings.
-   Sync preferences.
-   Device/session management.
-   Data export and deletion controls.

Never request or collect Google account passwords.

Google login must be separate from Google Drive authorization.

Allow local/offline use without mandatory login.

# PART 21 --- GOOGLE DRIVE INTEGRATION

Use the official Google Drive API.

Provide:

-   Connect Drive.
-   Disconnect Drive.
-   Browse folders.
-   Search files.
-   Open supported files.
-   Download.
-   Upload.
-   Create folders.
-   Rename.
-   Move.
-   Copy.
-   Delete with confirmation.
-   Import projects.
-   Export projects.
-   Backup projects.
-   Synchronize selected folders.
-   Upload APKs.
-   Upload build artifacts.
-   Upload audit reports.

Use appropriate least-privilege OAuth scopes.

Do not automatically upload user source code.

Do not expose OAuth tokens to Gemini.

Use resumable uploads and downloads where supported.

# PART 22 --- TERMINAL AND SYSTEM UTILITIES

Implement:

-   Terminal.
-   Shell history.
-   Output display.
-   Working-directory management.
-   Permission-aware commands.
-   Process management where supported.
-   File inspector.
-   Checksums.
-   Installed application manager.
-   APK backup.
-   Storage analyzer.
-   Image viewer.
-   Audio viewer.
-   Video viewer.
-   PDF viewer.
-   Plugin manager.
-   HTTP file utilities.

Terminal commands must respect Android security and sandbox
restrictions.

Shizuku and root support should be optional and clearly disclosed.

Require approval for privileged commands.

# PART 23 --- PLUGIN SYSTEM

Provide an extensible plugin architecture.

Support:

-   Plugin discovery.
-   Installation.
-   Removal.
-   Permissions.
-   Configuration.
-   Version management.
-   API compatibility.
-   Error reporting.
-   Isolation where practical.

Treat third-party plugins as untrusted and enforce least privilege.

# PART 24 --- LIVE CHANGE VIEW

Create a dedicated live code-change interface.

Display:

-   Original code.
-   Modified code.
-   Added lines.
-   Removed lines.
-   Modified lines.
-   File path.
-   Modification timestamp.
-   AI explanation.
-   Change status.
-   Apply.
-   Reject.
-   Revert.

Support multiple files and project-wide changes.

Maintain checkpoints and rollback capability.

Show progressive updates when the underlying tool supports streaming.

Never overwrite original project files without permission.

# PART 25 --- LIVE PROJECT LAB

Create an isolated development workspace.

Features:

-   Import project.
-   Duplicate project.
-   Working copy.
-   Project explorer.
-   Code editor.
-   Live preview.
-   Execution.
-   Testing.
-   Build.
-   Logs.
-   Error inspection.
-   Project comparison.
-   Version snapshots.
-   Restore.
-   Export.

All AI changes should default to an isolated working copy.

Require user approval before exporting changes to the original project.

# PART 26 --- LIVE PREVIEW ENGINE

Support live previews where technically possible.

### Web

-   HTML.
-   CSS.
-   JavaScript.
-   TypeScript.
-   React.
-   Vue.
-   Angular.

Support browser preview and hot reload where the selected toolchain
permits it.

### Android

-   Jetpack Compose previews.
-   XML layout previews.
-   Resource previews.
-   Emulator preview.
-   Test-device preview.
-   Debug APK builds.

### Flutter

-   Flutter preview.
-   Hot reload where supported.

### React Native

-   Fast Refresh where supported.

Display clear statuses:

-   LIVE.
-   RELOADING.
-   BUILDING.
-   ERROR.
-   NOT SUPPORTED.

Important: Arbitrary native Android changes cannot instantly change an
already-installed third-party APK. Use a compatible hot-reload system,
emulator/device testing or rebuild and reinstall.

# PART 27 --- BUILD CENTER

Build Center must support genuine toolchain integrations for:

-   Android Gradle.
-   Java.
-   Kotlin.
-   C/C++.
-   NDK.
-   Flutter/Dart.
-   React Native.
-   Expo where compatible.
-   Node.js.
-   Web projects.
-   Python.
-   Rust.
-   Go.
-   PHP.
-   .NET.
-   Unity where compatible.
-   Godot where compatible.

Provide:

-   Project detection.
-   Toolchain detection.
-   Dependency checks.
-   Build configuration.
-   Build execution.
-   Testing.
-   Artifact discovery.
-   Build logs.
-   Cancellation.
-   Retry.
-   Error analysis.
-   Build reports.

## BUILD WITH AI

Create an automated workflow:

1.  Scan project.
2.  Detect language and framework.
3.  Detect SDK and toolchain.
4.  Inspect dependencies.
5.  Audit project.
6.  Run tests.
7.  Identify errors.
8.  Explain errors.
9.  Propose fixes.
10. Apply approved fixes.
11. Re-run tests.
12. Compile.
13. Build.
14. Verify generated artifacts.
15. Display final results.

Use remote build workers for toolchains unsuitable for local Android
execution.

Obtain consent before uploading source code to a remote worker.

Use isolated build environments and retry limits.

Never display build success without verifying the actual output.

# PART 28 --- SECURITY AND PRIVACY

Security must be built into every module.

Requirements:

-   Local-first operation.
-   No mandatory cloud processing.
-   No automatic source-code upload.
-   Encrypted credential storage.
-   Protected signing keys.
-   Safe file paths.
-   Path traversal protection.
-   Archive bomb protection.
-   Resource limits.
-   Safe temporary files.
-   Recovery after interrupted operations.
-   Android permission transparency.
-   Sandboxed code execution.
-   Secure OAuth handling.
-   No sensitive information in logs.
-   Explicit permission for remote processing.
-   Explicit approval for destructive operations.

Never bypass Android security restrictions.

# PART 29 --- UNIFIED DEVELOPER WORKSPACE

Create a connected developer workspace.

### Desktop and tablet layout

-   Left: Project Explorer.
-   Center: Code Editor or Running APK.
-   Right: AI Assistant and Change Inspector.
-   Bottom: Console, Errors, Warnings, Build Logs and Diagnostics.

### Mobile layout

Use responsive navigation, tabs, draggable split panels and expandable
inspectors.

The user should be able to move between:

-   Project.
-   Code.
-   Running application.
-   APK Explorer.
-   AI assistant.
-   Live changes.
-   Debugger.
-   Preview.
-   Build output.

Keep the selected project and active file synchronized across relevant
modules.

# PART 30 --- DEVELOPMENT ROADMAP

Develop the application in controlled phases.

Do not attempt to generate the entire application in one uncontrolled
code-generation operation.

### Phase 1 --- Foundation

-   Project structure.
-   Branding.
-   Architecture.
-   Compose design system.
-   Navigation.
-   Dashboard.
-   Settings.

### Phase 2 --- File Manager

-   Storage.
-   Navigation.
-   File operations.
-   Search.
-   Bookmarks.
-   Permissions.

### Phase 3 --- Archive Manager

-   Extraction.
-   Creation.
-   Browsing.
-   Integrity checks.
-   Security.

### Phase 4 --- Code Studio

-   Editor.
-   Language registry.
-   Syntax highlighting.
-   Search.
-   Formatting.
-   Tabs.

### Phase 5 --- Hex and Comparison

-   Binary editor.
-   Text comparison.
-   Folder comparison.

### Phase 6 --- Execution Engine

-   Runtime adapters.
-   Compiler integration.
-   Console.
-   Sandboxing.

### Phase 7 --- Gemini Integration

-   API configuration.
-   Model verification.
-   AI chat.
-   Project context.

### Phase 8 --- AI Agent Tools

-   Tool registry.
-   Project inspection.
-   Auditing.
-   Permissions.

### Phase 9 --- AI Debugging and Patching

-   Error diagnosis.
-   Patch generation.
-   Diff.
-   Approval.
-   Verification.

### Phase 10 --- Live Change View

-   Original and modified code.
-   Multi-file changes.
-   Rollback.

### Phase 11 --- Project Lab

-   Isolated working copies.
-   Snapshots.
-   Restore.
-   Export.

### Phase 12 --- Live Preview

-   Web preview.
-   Android preview.
-   Supported hot reload.

### Phase 13 --- Build Center

-   Toolchain detection.
-   Compilation.
-   Build.
-   Artifact verification.

### Phase 14 --- APK Workshop

-   APK inspection.
-   Resource editing.
-   Rebuilding.
-   Signing.

### Phase 15 --- Reverse-Engineering Editors

-   DEX.
-   Smali.
-   AXML.
-   ARSC.
-   Cross-references.

### Phase 16 --- APK Interactive Screen Explorer

-   APK import.
-   Emulator integration.
-   Screen inspection.
-   Interaction history.
-   UI hierarchy.

### Phase 17 --- Tap-to-Code Trace Studio

-   Element selection.
-   Method tracing.
-   Resource mapping.
-   Decompiled code navigation.
-   Confidence and evidence reporting.

### Phase 18 --- APK Live Debugging

-   Logcat.
-   Runtime errors.
-   AI diagnosis.
-   Patch approval.
-   Rebuild and retest.
-   Screenshot and behavior comparison.

### Phase 19 --- Signing and Network

-   Signing.
-   Verification.
-   FTP/SFTP/SMB/WebDAV.
-   Optional Shizuku/root integration.

### Phase 20 --- Google Authentication and Drive

-   Google login.
-   OAuth.
-   Drive.
-   Backup.
-   Synchronization.

### Phase 21 --- Plugins and Production Security

-   Plugin system.
-   Permission audits.
-   Security review.
-   Performance.
-   Recovery.
-   Release readiness.

After each phase, run the appropriate tests and build checks before
proceeding.

# PART 31 --- STRICT DEVELOPMENT RULES

These rules are mandatory.

1.  Do not create fake buttons or fake functionality.
2.  Do not use placeholder results and present them as real.
3.  Do not fabricate APK analysis results.
4.  Do not fabricate decompiled code.
5.  Do not claim a language can execute without a genuine runtime.
6.  Do not claim successful compilation without a verified result.
7.  Do not claim a bug is fixed without testing.
8.  Do not overwrite original files without approval.
9.  Do not expose API keys, OAuth tokens or signing credentials.
10. Do not upload source code without user consent.
11. Do not bypass Android permissions or security.
12. Do not execute arbitrary code without sandboxing.
13. Do not claim live preview when only a static screenshot is
    available.
14. Do not claim arbitrary APKs support hot reload.
15. Do not run unlimited AI repair loops.
16. Do not silently replace the requested Gemini model.
17. Do not treat obfuscated or unavailable source as recoverable.
18. Do not present reconstructed code as original source.
19. Do not hide build errors.
20. Do not silently corrupt APKs or archives.
21. Do not remove existing working functionality during upgrades.
22. Do not create disconnected duplicate modules.
23. Do not mark incomplete functionality as complete.
24. Clearly label unsupported functionality as NOT IMPLEMENTED.
25. Respect third-party software licenses and require authorization for
    application inspection and modification.

# PART 32 --- TESTING AND ACCEPTANCE CRITERIA

The finished application must demonstrate:

### File management

-   Browse and manage real files.
-   Create, rename, copy, move and delete.
-   Work with supported storage locations.
-   Recover from interrupted operations.

### Archives

-   Open and extract supported formats.
-   Create supported archives.
-   Validate archive integrity.

### Code Studio

-   Open and edit supported languages.
-   Search and replace.
-   Save changes.
-   Maintain editor state.

### AI Agent

-   Read actual project files.
-   Audit real code.
-   Identify evidence-supported issues.
-   Generate patches.
-   Show diffs.
-   Apply approved changes.
-   Run tests.
-   Report genuine results.

### Execution and builds

-   Execute supported code.
-   Display actual output.
-   Compile supported projects.
-   Build APKs.
-   Verify generated artifacts.

### APK Workshop

-   Import APK.
-   Inspect manifest and metadata.
-   Inspect resources.
-   Inspect DEX.
-   Edit supported resources and Smali.
-   Rebuild and sign.

### Interactive APK Reverse Engineering

-   Launch APK in an authorized test environment.
-   Display its actual UI.
-   Interact with controls.
-   Select a button.
-   Trace it to evidence-supported methods and resources.
-   Open the corresponding reconstructed representation.
-   Modify code or resources.
-   Rebuild and reinstall.
-   Observe real errors.
-   Diagnose errors.
-   Apply approved fixes.
-   Verify the updated behavior.

### Google services

-   Authenticate using Google Sign-In.
-   Connect Drive.
-   Upload and download selected files.
-   Back up and restore projects.

### Security

-   Preserve original files.
-   Protect credentials.
-   Enforce permissions.
-   Sandbox execution.
-   Maintain audit logs.
-   Support rollback.

# PART 33 --- REQUIRED REPORT AFTER EVERY DEVELOPMENT PHASE

After every phase, report:

1.  Phase completed.
2.  Files created.
3.  Files modified.
4.  Architecture changes.
5.  Dependencies added.
6.  Features implemented.
7.  Features still pending.
8.  Tests executed.
9.  Actual test results.
10. Compilation results.
11. Build results.
12. Known limitations.
13. Security considerations.
14. Next phase.

Never claim that a feature is complete merely because its UI has been
created.

# FINAL PRODUCT VISION

AI Manager should become a unified Android workstation that combines:

-   Advanced file management.
-   Universal code editing.
-   Multi-language development.
-   Code execution.
-   APK editing.
-   APK reverse engineering.
-   Interactive application exploration.
-   Tap-to-code tracing.
-   Live code changes.
-   Real-time error detection.
-   AI debugging and repair.
-   Application preview.
-   Compilation and building.
-   APK signing.
-   Google authentication.
-   Google Drive.
-   Secure project management.

The defining capability is the connection between a running Android
application and its underlying reconstructed implementation:

**Import APK → Launch App → Explore Screens → Select Any UI Element →
Trace to Code → Modify Code → Detect Errors → AI Fix → Rebuild → Test →
Verify.**

Build this as a real, professional, secure and extensible Android
development environment.

Start by analyzing the complete requirements, identifying technical
feasibility, designing the architecture, selecting genuine libraries and
tools, and preparing the development roadmap.

Do not begin by generating a superficial UI for every feature.

First establish a reliable foundation, then implement each module
incrementally, test it and report its actual status.
