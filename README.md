# mine-city-2000
MineCity 2000 is a program that converts SimCity 2000 cities into Minecraft (Java Edition) worlds

From this:

![](https://raw.githubusercontent.com/jgosar/mine-city-2000/master/screens/mc2k-a.PNG)

Into this:

![](https://raw.githubusercontent.com/jgosar/mine-city-2000/master/screens/mc2k-b.PNG)

## Overview

The program works by reading a *.sc2 city file created by SimCity 2000. It then maps the terrain and places all the buildings into a Minecraft world.

See it in action:

https://www.youtube.com/watch?v=R6RW6WouGbE

https://www.youtube.com/watch?v=Z3FkM7GLxKo

https://www.youtube.com/watch?v=EhIF_1SuZLs

## Using the web app

You can try MineCity 2000 without installing anything: https://jgosar.github.io/mine-city-2000/

The conversion runs entirely in your browser; your city file is never uploaded anywhere.

1. Drop your *.sc2 city file onto the page (or choose it with the file picker).
2. Tick "Fill underground area" and/or "Generate terrain around the city" if you want them (see "Running the CLI" below for what they do).
3. Click "Convert" and wait for the progress bar to finish. "Preview in 3D" then shows the city right away in the viewer described below, without downloading it.
4. Download the resulting zip. It contains a folder named after your city: unzip it into the `saves` folder of your Minecraft install directory, so that `saves/<city>/level.dat` exists.

The first conversion downloads about 24 MB of building models, so the first run takes a bit longer. A conversion takes a few seconds on a modern laptop.

It has been tested in current versions of Chrome and Firefox, and in the WebKit engine that Safari is built on (Safari itself has not been tested yet).

## Previewing a city in 3D without Minecraft

The viewer shows an exported city in the browser, all of it at once, in a 3D, an isometric and a top-down view: https://jgosar.github.io/mine-city-2000/viewer/

To just have a look, open the demo city: https://jgosar.github.io/mine-city-2000/viewer/?demo (a 7.5 MB download)

Everything happens in your browser; your city is never uploaded anywhere. A city that you have just converted in the web app opens there with "Preview in 3D". For any other exported city:

1. Open the page in Chrome or Edge (Firefox should work too, but has not been tested).
2. Choose the city's folder with the button, or drop the folder or the web app's zip onto the page. Chrome does not allow dropping folders from `.minecraft/saves`, so use the button for those.
3. For the real textures, choose your own `minecraft.jar` of Minecraft 1.4.7 or older (or a texture pack from that time). The browser remembers it. Without it blocks are drawn in plain colours; Minecraft's textures are not part of this project.

Keys: `1`, `2` and `3` switch the view, `Q` and `E` rotate the isometric view, `W` `A` `S` `D`, `Space` and `Shift` fly in the 3D view, and `F` shows drawing statistics.

In the 3D view, `G` or the "Walk" button switches between flying and walking. On foot you can't go through blocks, `Space` jumps one block high and `Shift` runs; click the city to look around with the mouse and press `Esc` to get the cursor back. Slabs, stairs, ladders and water work as in Minecraft, except that closed doors let you through. If you start high above the city you land at the place in the middle of the screen.

On a phone or tablet it works like a map app: drag with one finger to move, pinch to zoom, double tap to come closer, and twist two fingers to rotate (the isometric view turns in quarter steps, and the top-down view always has north up). In the 3D view, two fingers moved up or down together tilt the city. After tapping "Walk" there is a stick for walking (push it past its edge to run) and a "Jump" button, and dragging looks around.

The button at the right end of the toolbar shows the city on the full screen; press it again or `Esc` to leave. The toolbar hides there as soon as you move the city, and the small button in the top left corner brings it back. Safari on the iPhone does not offer this to web pages, so the button is missing there.

The isometric view draws heights at about 82 % (√(2/3)), because the building models have one block for every pixel of SimCity's pictures: this gives them the proportions they have in SimCity. The 3D view shows the real proportions of the Minecraft world.

What differs from Minecraft: distant parts are simplified, the hollow space under the terrain is shown as solid rock, water stands still, and there are no animals, clouds or nights. The obsidian wall around the city is hidden until you tick "Surroundings". Worlds that were opened in Minecraft 1.13 or newer can't be read, because that rewrites them in another format; export the city again instead.

The sources are in the `viewer` folder. To build it yourself, run `npm ci` and `npm run build` there (this needs Node.js 22.18 or newer) and open `viewer/dist/viewer.html`, a single file that also works from your disk without a server. `npm run check` checks the types, `npm test` runs the unit tests, and `npm run e2e` tests the built page in Chrome (set `JAR` to a `minecraft.jar` to include the textures and `OUT` to keep the screenshots).

## Building the app from source code

- Install the Microsoft .NET SDK 10
- In the repo root run `dotnet workload restore`
- Install Node.js 22.18 or newer (24 recommended). Check with `node -v` and `npm -v`: npm should be version 10 or newer, because older versions rewrite `package-lock.json` in an outdated format
- In the repo root run `dotnet build`. The first build runs `npm ci` in `MineCity2000.Wasm` to download the web page's dependencies, so you don't need to run `npm install` yourself (`npm install` can change `package-lock.json`; `npm ci` never does)

## Developing in Visual Studio Code

The repository has a `.vscode` folder with settings that let you build, run and debug the CLI from VS Code without typing any commands:
- `.vscode/launch.json` defines the "Launch CLI" debug configuration. This is what VS Code runs when you press F5 (or click the green play button in the "Run and Debug" view).
- `.vscode/tasks.json` defines the build tasks. "Launch CLI" runs the `build-cli` task before every start, so you always debug your latest code. The other tasks (`build` for the whole solution, `publish` and `watch`) can be started from "Terminal -> Run Task...".
- `.vscode/settings.json` tells VS Code to use the C# extension for the projects.

To get started:
1. Install the .NET SDK 10 and, in VS Code, the C# extension (`ms-dotnettools.csharp`). It provides the debugger that "Launch CLI" uses.
2. Open the repository root folder in VS Code ("File -> Open Folder..."). Open the root itself, not a subfolder, because the settings refer to paths relative to it (`${workspaceFolder}`).
3. Set the city file you want to convert in `.vscode/launch.json` (see below).
4. Open the "Run and Debug" view (Ctrl+Shift+D), choose "Launch CLI" and press F5.

"Launch CLI" only builds the CLI and the libraries it uses, so it doesn't need the `wasm-tools` workload or Node.js that the web app needs. You can set breakpoints in any of the C# projects it uses (SimCityReader, MineCity2000, MinecraftEditor, AnvilFile); the program's output appears in VS Code's terminal panel.

## Downloads

The easiest way to use MineCity 2000 is the web app, which needs no installation: https://jgosar.github.io/mine-city-2000/ (see "Using the web app" above).

If you prefer the command line, or want to call MineCity 2000 from a script, download the CLI (Command-line interface) for your platform from the latest release: https://github.com/jgosar/mine-city-2000/releases/latest

Each platform has its own zip file, which contains the program and everything it needs (you don't have to install .NET):
- `mc2k-cli-win-x64.zip`: Windows (64-bit)
- `mc2k-cli-osx-arm64.zip`: macOS on Apple silicon (M1 and newer)
- `mc2k-cli-osx-x64.zip`: macOS on Intel processors
- `mc2k-cli-linux-x64.zip`: Linux (64-bit)

The older `.rar` releases (the ones with the GUI, `mc2k-release.rar` and `mc2k-release-cli.rar`, and the legacy version `mc2k-release-legacy.rar`) are historical. They are still available on the releases page, but they are no longer maintained and the GUI has been removed from the project; use the web app or the CLI instead.

## Running the CLI (Command-line interface)

Unzip the file you downloaded and run the program from a terminal, giving it your *.sc2 city file:

    ./MineCity2000 city.sc2

On Windows it is `MineCity2000.exe city.sc2`. A good place to look for your city files would be `C:\Program Files\Maxis\SimCity 2000\Cities`. But if you can't find it, open the city in SimCity 2000, click "File->Save city as" and put it in a place where you will find it.

The program creates a folder named after the city file (lower-cased, so `City.sc2` becomes `city`) and puts the Minecraft world in it. By default this folder goes into the `saves` folder of your Minecraft install if the program finds one (for example `C:\Users\[username]\AppData\Roaming\.minecraft\saves` on Windows), so you can open Minecraft and you should see your city among the saved games. Otherwise it goes into a `generated` folder next to the program. Use `-o` to choose a different output directory.

Options (run the program without arguments to see them again):
- `-o, --output <directory>`: The output directory. The city is saved into a subfolder of it, named the same as the city file.
- `-f, --fillUnderground`: Fills the underground sections of the city with sandstone, so you can't fall through when digging down (instead of having it empty). This increases the memory usage and the generation time.
- `-g, --generateTerrain`: Lets Minecraft generate its own terrain around the city instead of creating an obsidian wall around the city with nothing outside.
- `-c, --continue`: Continues console execution after the command is finished, instead of waiting for the user to press a key after reading the output.
- `--timestamp <unix seconds>`, `--seed <number>`: Fix the timestamps and the random seed written into the world, so that two runs produce identical files (used by the tests).

Options that you want to use on every run can be put into the `default_args.txt` file next to the program, one per line. The wiki has some more CLI usage notes: https://github.com/jgosar/mine-city-2000/wiki/CLI-usage

On macOS the first run may be blocked because the program is downloaded from the internet and is not signed. Either remove the quarantine flag once with `xattr -dr com.apple.quarantine .` in the unzipped folder (or `xattr -d com.apple.quarantine MineCity2000` for the program alone), or right-click the program in Finder and choose Open. On Linux you might need to make it executable first: `chmod +x MineCity2000`.

Your antivirus might think that MineCity 2000 is a virus. It's not. If Windows SmartScreen warns about an unsigned app, choose "More info" and then "Run anyway".

### The command-line arguments in launch.json

These two lines in `.vscode/launch.json` say which program to start and what to pass to it:

```jsonc
"program": "dotnet",
"args": ["${workspaceFolder}/MineCity2000.Cli/bin/Debug/net10.0/MineCity2000.dll", "C:\\Program Files\\Maxis\\SimCity 2000\\CITIES\\test.sc2", "-c"], //Change this on your dev environment
```

Pressing F5 is the same as running this in a terminal from the repository root, but with the debugger attached:

    dotnet MineCity2000.Cli/bin/Debug/net10.0/MineCity2000.dll "C:\Program Files\Maxis\SimCity 2000\CITIES\test.sc2" -c

The items in `args` are:
- The compiled CLI that the `build-cli` task produces. The CLI's program file is named `MineCity2000.dll`. You don't need to change this.
- The SimCity 2000 city file (*.sc2) to convert. **You will most likely need to change this**, because it points to a file on the original developer's computer. If you don't have SimCity 2000, use the test city that comes with the repository: `"${workspaceFolder}/MineCity2000.Tests/Fixtures/test.sc2"`. In JSON, backslashes in Windows paths have to be doubled (`C:\\Games\\city.sc2`), or you can use forward slashes instead (`C:/Games/city.sc2`).
- Any of the options described in "Running the CLI" above. `-c` makes the program exit when it's done, instead of waiting for you to press a key. To add more options, add them as separate items, for example `"-g"` or `"-o", "C:\\Temp\\worlds"`.

The output follows the same rules as when you run the CLI yourself: if the program finds your Minecraft `saves` folder the world goes there, otherwise it goes into `MineCity2000.Cli/bin/Debug/net10.0/generated`. Note that if a world with the same name already exists in that folder (for example a `test` world from an earlier run), it is deleted and replaced.

While debugging, put options into `args` and not into `default_args.txt`: every build copies `MineCity2000.Cli/default_args.txt` next to the program again, so changes you make to the copy in the `bin` folder are lost.

`.vscode/launch.json` is part of the repository, so after you change the city file path git will show it as modified. Leave that change out of your commits, so it doesn't replace other developers' paths.

## Opening generated worlds in Minecraft Bedrock Edition

This project was started quite some time ago (2014), so it only generates Minecraft Java Edition worlds. To be exact, the generated worlds are based on Minecraft Java edition v1.3.2, so they should work on any Minecraft Java edition version that's newer than that.

If you wish to open a generated world in Minecraft Bedrock edition, you can convert it using this converter: https://chunker.app/.
I have tested it with a world that was generated by MineCity 2000 and it works almost perfectly.
The only difference is that you can't fly around as fast, because that was my custom setting in the generated Java Edition world.
But as you can see in the screenshot below, the draw distance in Bedrock Edition can be much much greater (Click for larger images):

<a target="_blank" rel="noopener noreferrer nofollow" href="https://user-images.githubusercontent.com/36840705/206261457-3b6266d3-07da-4b7a-b6c6-0c6c4264a4aa.png"><img src="https://user-images.githubusercontent.com/36840705/206261457-3b6266d3-07da-4b7a-b6c6-0c6c4264a4aa.png" alt="image" width=45%></a>
<a target="_blank" rel="noopener noreferrer nofollow" href="https://user-images.githubusercontent.com/36840705/206260351-4b5b4f91-d983-4505-ab00-50c6c76d537a.jpg"><img src="https://user-images.githubusercontent.com/36840705/206260351-4b5b4f91-d983-4505-ab00-50c6c76d537a.jpg" alt="mc2k-bedrock-4K" width=45%></a>

Here's a video from this city in Minecraft Bedrock Edition: https://youtu.be/w_fU_Cy6xCA


## Projects

The repository contains these projects:
- SimCityReader: Reads information about the city map from a *.sc2 city file (terrain, water, buildings, and which way bridges, runways and piers run, taken from the file's XBIT rotate flag and the saved compass)
- AnvilFile: Contains utility classes for working with Minecraft's Anvil file format
- MinecraftEditor: Contains classes for creating and editing a Minecraft world
- MineCity2000: The conversion library: creates the Minecraft world with terrain and buildings
- MineCity2000.Cli: The command-line interface
- MineCity2000.Wasm: The conversion library compiled to WebAssembly, with the Web Worker that runs it in the browser and the small Preact + TypeScript page behind the web app link above (sources in `web`, bundled into `wwwroot`)
- MineCity2000.Tests: Unit and golden-master tests
- viewer: The 3D preview of exported cities (TypeScript and WebGL 2). It is not part of the solution; the "Pages" GitHub Actions workflow publishes it with the web app
- building-tool: A page for your own computer that helps with designing and adding buildings (TypeScript, run directly by Node.js), and the visual test of all building models. It is not part of the solution either

For building the app from the source code you need the .NET SDK 10.0 (see "Building the web app" below for what building the web app needs on top of that). The engine, the CLI and the tests build and run on Windows, macOS and Linux with `dotnet build` and `dotnet test`; `dotnet build mine-city-2000.sln` builds everything, including the web app, so it additionally needs the `wasm-tools` workload, Node.js and npm (see below). The projects are set up for development with Visual Studio Code, see "Developing in Visual Studio Code" above. `dotnet publish MineCity2000.Cli -c Release -r <rid> --self-contained true` produces the same folder that is zipped for the releases (for example `-r osx-arm64`; the releases are built by the "Release" GitHub Actions workflow when a `v*` tag is pushed).

This is a development version, so do not be surprised if something doesn't work. Please open an issue on GitHub if you encounter any problems.

At the current stage, not all buildings are supported, so there will be some holes between the buildings in a generated world.

Stuff that does NOT work yet:
- Subways
- Highways (mostly)
- Underwater pipes?
- Highway on-ramps and the airport's crossing runway, control towers, tarmac and crane have no building models yet
- ???

### Building the web app

`MineCity2000.Wasm` is built with the .NET `wasm-tools` workload (`dotnet workload install wasm-tools`); because it is part of `mine-city-2000.sln`, building the whole solution needs this workload too.

The page is written in TypeScript with Preact: the sources are in `MineCity2000.Wasm/web/`, and esbuild bundles them into `MineCity2000.Wasm/wwwroot/app.js` and `converter-client.js` (generated files, ignored by git) as part of every `dotnet build`, `dotnet run` and `dotnet publish` of `MineCity2000.Wasm` (it reruns only when the page sources change). This needs Node.js 22.18 or newer (24 recommended) and npm. The first build runs `npm ci` automatically, which needs network access once to download the page's dependencies (preact, esbuild, typescript and the Node type definitions).

For development run `dotnet run --project MineCity2000.Wasm` and open the printed URL (an interpreter build: a conversion takes about 11 seconds). The page is bundled automatically before it starts; to rebuild it on every save while you edit it, run `npm run watch` in `MineCity2000.Wasm` next to it and reload the page. `npm run watch` leaves an unminified bundle and source maps behind, so after using it run `npm run build` (or let `dotnet build` do it after a source change) before publishing. `dotnet publish MineCity2000.Wasm -c Release` produces the complete site in `MineCity2000.Wasm/bin/Release/net10.0/publish/wwwroot`; serve that folder with any static web server, for example `python3 -m http.server 8765 -d MineCity2000.Wasm/bin/Release/net10.0/publish/wwwroot`, and open `http://localhost:8765/` (a `file://` URL does not work for module workers).

The page's unit tests run with `npm test` in `MineCity2000.Wasm` (Node runs the TypeScript tests directly, no build needed), and `npm run check` type-checks the page and the tests. The end-to-end check, which converts the test city in headless Chrome through the real page and compares the result with the golden baseline, runs with `node MineCity2000.Wasm/tests/e2e/chrome-e2e.mjs` after a Release publish. All of these need Node.js 22.18 or newer, and the end-to-end check also needs Chrome (set `CHROME` if it is not in the usual place).

### Running the tests

Run `dotnet test MineCity2000.Tests`. Use `--filter Category!=Slow` to skip the ~2-minute fill-underground test.
The golden-master tests compare generated worlds with the baseline worlds in `MineCity2000.Tests/Fixtures/baseline`;
to regenerate those baselines after an intentional output change, run `MC2K_UPDATE_BASELINE=1 dotnet test MineCity2000.Tests --filter Category=Golden` (on Windows, set the variable first: `set MC2K_UPDATE_BASELINE=1` in cmd.exe or `$env:MC2K_UPDATE_BASELINE=1` in PowerShell, and remove it again afterwards), then run `dotnet test MineCity2000.Tests` normally afterwards.
Regenerating rewrites both baseline zips (zip entries carry timestamps), so they show as ~16 MB changed even when the content is identical; only commit them after a golden test failed for an intended output change.

The web page has its own tests, see "Building the web app" above. The building models are checked by a visual test in the `building-tool` folder, see its [README](building-tool/README.md#tests).

## If you would like to help

Let me know about any bugs or other problems you encounter.

If you know a community that might be interested in this project, tell them about it.

If you have the time, patience and skills, you can design a few more of the missing buildings. The building tool shows which ones are missing and helps with the steps: run `npm start` in the `building-tool` folder and follow its [instructions](building-tool/README.md). Please let me know if anything is unclear.

## Changelog:

Unreleased:
- The CLI now runs on Windows, macOS and Linux, with a zip file for each platform on the releases page
- The conversion needs about 5 times less memory and is faster, and the generated worlds are identical
- New web app: convert a city in your browser without installing anything
- The MAUI GUI has been removed (use the web app or the CLI)
- Automated tests, and continuous integration on Windows, macOS and Linux
- New building tool: a local page that lists all buildings and prepares sketches and Minecraft worlds for them (it replaces `building_stats.xlsx`)

The minecraftforums version:
v0.1:
Buildings:
- Upper class homes 1-4
- Medium Condominiums 2
- Police Station
- Water Pump
- Middle class homes 5

Features:
- Power lines
- Roads
- Ground water
- Trees


v0.1-v0.2:
New buildings:
- Middle class homes 2
- Medium Condominiums 1
- Medium Condominiums 3
- Middle class homes 4
- Middle class homes 3
- Small warehouse 1
- Small warehouse 2
- Gas station 1
- Small office building 2
- Chemical storage
- Gas station 2
- Toy store
- Industrial substation
- Convinience store
- Small Factory 3
- Small Factory 4
- Small Factory 5
- Small Factory 6
- Medium office 5
- Medium office 6
- Medium Appartments 2

New features:
- Tunnels
- Railways
- The file selectors on the GUI automatically open at the most probable location for SimCity and Minecraft installs

Fixed bugs:
- Water level is read correctly from SimCity file
- Program does not crash if an object needs to be at a height greater than 255


v0.2-v0.3:
New buildings:
- Office/Retail
- Medium office 3
- Medium office 4
- B&B Inn
- Warehouse
- Small office 1
- Port warehouse
- Large warehouse 1
- Small Park
- Lower class homes 1
- Lower class homes 2
- Lower class homes 3
- Church
- Fire Department
- Large Factory
- Medium Factory
- School


The GitHub version:
- Refactored code

New buildings:
- Runway
- Pier
- Middle class homes 1
- Hospital
- Medium Appartments 1
- Small Appartments 1
- Corporate Headquarters
- Abandoned building 1
- Abandoned building 2
- Big Park
- Small Appartments 2
- Small Appartments 3
- Statue

## Contact

<minecity.2000@gmail.com>
