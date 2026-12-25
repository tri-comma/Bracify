# Install and Start

[← Documentation index](./README.md) | Language: [日本語](../ja/install.md) | **English**

How to start using Bracify Studio on Windows and Mac: download a zip, extract it and start Studio. You do not need Node.js.

## Before you start

These downloads do not carry a signature that proves the developer to Microsoft or Apple, so a warning appears the first time you start Studio.

- Only open a file that you downloaded yourself from the [Bracify Releases page](https://github.com/tri-comma/Bracify/releases), and follow the steps on this page.
- Do not open a copy that you got anywhere else.
- If you are not comfortable with this, do not open it.

## Download

1. Open [Releases](https://github.com/tri-comma/Bracify/releases) and look at "Assets" of the newest version.
2. Choose the zip for your computer (`…` stands for the version number).

   | Computer | Zip to choose |
   |---|---|
   | Windows (10 or later) | `Bracify-Studio-…-windows-x64.zip` |
   | Mac (macOS 13 or later) where About This Mac shows "Chip" | `Bracify-Studio-…-mac-apple-silicon.zip` |
   | Mac (macOS 13 or later) where About This Mac shows "Processor" | `Bracify-Studio-…-mac-intel.zip` |

   You can open About This Mac from the Apple menu in the corner of the screen ([Apple's explanation](https://support.apple.com/en-us/116943)).

**Do not choose "Source code".** It is not Studio; it is for developers. If there is no zip whose name starts with `Bracify-Studio-`, the downloads are not available yet.

There is no zip for Linux. To use Studio on Linux (advanced), see [starting from source](./deployment.md#development-flow).

## Start Studio

What you see may differ a little depending on your version of Windows or macOS.

### Windows

1. Right-click the downloaded zip, select "Extract All...", and follow the instructions ([Microsoft's explanation](https://support.microsoft.com/en-us/windows/zip-and-unzip-files-8d28fa72-f2f9-712f-67df-f80cf89fd4e5)). Do not start Studio from inside the zip.
2. Open the new `Bracify-Studio-…` folder and double-click `Bracify Studio.exe`.
3. If a screen says "Windows protected your PC", click "More info", then "Run anyway".

If it does not open, see [Troubleshooting](#troubleshooting).

### Mac

1. Double-click the downloaded zip to extract it.
2. Move `Bracify Studio` from the new `Bracify-Studio-…` folder to the Applications folder.
3. Double-click `Bracify Studio`. If a warning appears, close it.
4. Open System Settings from the Apple menu, click "Privacy & Security", and scroll down to "Security".
5. Click "Open Anyway". This button is available for about an hour after you try to open the app in step 3. If you see "Open" instead, click that first. If you see neither, start again from step 3.
6. If the warning appears again, click "Open". If you are asked for a password, enter the one you use to log in to your Mac.

From then on, you can open it by double-clicking.

Apple does not recommend opening apps it has not checked in this way. Please also read Apple's explanations before you open it: [Safely open apps on your Mac](https://support.apple.com/en-us/102445) and [Open a Mac app from an unknown developer](https://support.apple.com/guide/mac-help/mh40616/mac).

## Where to keep your sites

Create your site folders **outside the `Bracify-Studio-…` folder**, for example in Documents. If a site is inside it, you will delete the site together with the old version.

## Replace it with a new version

Studio does not update itself. To use a new version:

1. Quit Studio.
2. [Download](#download) the zip of the new version and extract it.
3. On Windows, start `Bracify Studio.exe` in the new folder. On a Mac, replace `Bracify Studio` in the Applications folder with the new one, then start it.
4. Once it starts, delete the old folder. Before you do, make sure that none of your site folders are inside it.

The list of your projects is stored [outside the Studio folder](./studio.md#where-the-project-list-is-stored), so it is still there in the new version. You may see the first-time warning, and need the same steps, again.

## Stop using Studio

1. Quit Studio.
2. On Windows, delete the `Bracify-Studio-…` folder. On a Mac, delete `Bracify Studio` from the Applications folder. Before you do, make sure that none of your site folders are inside what you delete.

Sites you created elsewhere stay as they are. The `.bracify` folder in your home folder also stays. It holds the list of your projects, the key used to publish your sites and so on, so do not delete it if you might use Studio again.

## Troubleshooting

| What happened | What to do |
|---|---|
| You cannot find a zip whose name starts with `Bracify-Studio-` | The downloads are not available yet. "Source code" does not work instead |
| It does not open on a computer from your company or school | The administrator's settings may prevent it. Ask your administrator |
| "Smart App Control" in Windows 11 blocked it | You cannot use the current download on that PC. There is [no way](https://support.microsoft.com/en-us/windows/smart-app-control-frequently-asked-questions-285ea03d-fa88-4d56-882e-6698afdb7003) to allow just this app. This feature protects your PC, so do not turn it off |
| Your Mac warns that the app is damaged or will damage your computer | Do not open it. Delete it and download it again from the Releases page. Also check that the zip is the one for your type of Mac |
| It still does not open | Open an [Issue](https://github.com/tri-comma/Bracify/issues) with the type of computer, the version of Windows or macOS, and the text on the screen |

## Checking the files (advanced, optional)

`SHA256SUMS.txt`, next to the zips, lists the SHA-256 value of each zip. It is for checking that a file was not corrupted while downloading. Because it is kept in the same place as the zips, it does not prove that they have not been tampered with, and it does not replace a signature.
