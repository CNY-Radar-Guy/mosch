' MOSCH desktop shortcut helper: make sure the MOSCH server is up (start the Mosh-App task if not), then open it.
Set sh = CreateObject("WScript.Shell")
Function Alive()
  Alive = False
  On Error Resume Next
  Set x = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  x.setTimeouts 1000, 1000, 1500, 1500
  x.Open "GET", "http://127.0.0.1:8790/api/alive", False
  x.Send
  If Err.Number = 0 Then If x.Status = 200 Then Alive = True
  On Error GoTo 0
End Function
If Not Alive() Then
  sh.Run "schtasks.exe /Run /TN ""Mosh-App""", 0, True
  For i = 1 To 30
    WScript.Sleep 500
    If Alive() Then Exit For
  Next
End If
sh.Run "http://localhost:8790"
