' Runs the MOSCH server with no window and waits, so a scheduled task can restart it on failure.
' Uses the folder this script lives in; requires node.exe on PATH.
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = root
rc = sh.Run("cmd.exe /c node """ & root & "\server.js"" >> """ & root & "\logs\node-stdout.log"" 2>&1", 0, True)
WScript.Quit rc
