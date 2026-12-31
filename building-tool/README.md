# How to design and add new buildings

The building tool is a page that runs on your own computer. It shows which buildings are done and which are missing, and does the mechanical steps of adding one. It needs no internet connection.

## What you need

- [Node.js](https://nodejs.org) 22.18 or newer
- Minecraft Java Edition 1.12 or older (newer versions save worlds in a format that this project can't read)
- SimCity 2000 for Windows, for the original pictures. You don't need SCURK or screenshots: the tool reads the pictures from the installed game.
- A pixel editor such as MS Paint
- Optionally a world editor such as MCEdit

## Start the tool

In the `building-tool` folder run `npm start` (no `npm install` needed). It opens http://127.0.0.1:2000/ in your browser; stop it with Ctrl+C.

If it doesn't find SimCity 2000 or Minecraft, set the environment variable `SIMCITY2000_DIR` to the folder of the game, or `MINECRAFT_SAVES_DIR` to Minecraft's `saves` folder.

## Add a building

1. **Pick one.** Show "missing" and sort by "priority" to see first what would improve a typical city the most.
2. **Create sketch.** This saves `building-tool/sketches/<ID>.png` with the original picture and its front, right and top views, plus three empty frames. Draw the clean views into the frames (top; below it front and right). One pixel is one block. Match the original as exactly as you can.
3. **Create world.** This adds a world to Minecraft, named after the building, with the marked ground but without any blocks of the building.
4. **Build it** in Minecraft according to the sketch.
   - The left and rear sides are not visible in SimCity, so use your judgment there.
   - The materials don't matter much, but the colours should match closely. Many buildings use wool.
   - Make the inside sensible: rooms, lighting, and a staircase that reaches all floors. Smaller buildings can have some furniture too.
5. **Copy to buildings.** Save and quit in Minecraft first. The tool shows the original, the current model and your world next to each other before it copies anything.
6. **Open a pull request** with the two files: `buildings/<ID>.mca` and its picture `building-tool/tests/renders/<ID>.png`. If the tool says that the building occurs in the test city, run the command it shows and add the changed baseline worlds too.

To change an existing building, choose "Open in world" instead of step 3: the world then has the building in it.

Some buildings have two models. Bridges, runways and piers have one for each direction (the one with `r` runs along the z axis). Hydroelectric plants have `a` for slopes that rise towards the back and `b` for slopes that rise towards the front.

The tool only ever changes worlds that it has created itself (`mc2k-<ID>` in the saves folder), and asks before it replaces a world or a sketch.

### The views in the sketch

SimCity's pictures go down one pixel for every two pixels to the side, so the front and right views are skewed vertically by exactly 1:2, and the top view is the front view skewed horizontally by exactly 1:1. To do it by hand in MS Paint, use 27° and 45°: Paint only accepts whole degrees, and 27° is the closest to the real angle of 26.57°.

Small white details can look different from the game. The game's graphics have holes there, through which SimCity and SCURK show the ground, most likely because white was the colour for "transparent" when they were made. The tool fills these holes with white.

## Tests

Run `npm ci` once, then `npm run check` (types) and `npm test`.

`npm test` includes a visual test: every model is drawn from the front and from the back and compared with its picture in `tests/renders`, pixel by pixel. Pictures of the differences are saved in `tests/failures` (on GitHub they are attached to the failed run). If a change is intended, run `npm run renders` and look at the changed pictures before committing them. Changes that are only visible inside a building are not noticed.

SimCity's own pictures are copyrighted: never commit them or the sketches.
