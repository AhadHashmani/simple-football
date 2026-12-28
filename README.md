# Simple Football

A phone browser football game. Play it here:

**https://ahadhashmani.github.io/simple-football/**

Simple Football is a fan project by Ahad Hashmani. It is based on the Retro
Bowl Ultimate mod by Jaxson Bunch and TFM. Retro Bowl is made by New Star
Games. No ads, no analytics, no AI calls.

## Source files

The game has 3,158 files (about 122 MB). They are too big for one upload, so
they are attached to the
[Releases](https://github.com/AhadHashmani/simple-football/releases) page as
8 zip parts:

| Part | File | Size |
| --- | --- | --- |
| 1 | `simple-football-part-1-fields-d2.zip` | 16 MB |
| 2 | `simple-football-part-2-fields-fbs.zip` | 13 MB |
| 3 | `simple-football-part-3-fields-fcs.zip` | 11 MB |
| 4 | `simple-football-part-4-sound-a.zip` | 18 MB |
| 5 | `simple-football-part-5-sound-b.zip` | 18 MB |
| 6 | `simple-football-part-6-game-packs.zip` | 18 MB |
| 7 | `simple-football-part-7-js.zip` | 3 MB |
| 8 | `simple-football-part-8-rest.zip` | 9 MB |

Download all 8 parts into one folder and unzip them. They merge into one
folder named `simple-football`.

## How the site is published

`.github/workflows/deploy.yml` runs when a release is published. It downloads
the zip parts from that release, unzips them, and publishes the site to GitHub
Pages.
