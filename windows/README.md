# Job Apply on Windows

Install Python 3, Node.js LTS (22.13 or newer), Chrome, and LibreOffice. In the project folder, double-click **Job Apply.cmd**. The launcher installs project dependencies on the first run and opens the dashboard. Keep the launcher console open while you use Job Apply. Double-click **Close Job Apply.cmd** to shut it down.

In Chrome, open `chrome://extensions`, enable Developer mode, and load the project's `filler` folder as an unpacked extension. Its default server address is `http://localhost:5070`.

To build the optional Start / Stop window, install the .NET 8 SDK and run these commands from the project folder in PowerShell.

```powershell
dotnet publish .\windows\JobApply.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true
Copy-Item '.\windows\bin\Release\net8.0-windows\win-x64\publish\Job Apply.exe' .
```

Double-click **Job Apply.exe** in the project folder. Its buttons run the same shortcuts. The executable includes the .NET runtime and uses the project's Python, Node.js, and browser dependencies.

For a Windows smoke test, run `py -3 -m unittest test_launcher`, start the app, check `http://localhost:5070/test`, and fill one Workday application through Review. Then stop the app and confirm the server, dashboard, and any filler windows it started have closed.
