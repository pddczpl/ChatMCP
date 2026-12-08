using ChatMCP.Native;
using System.Text;
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Collections.Generic;
using System.ComponentModel;
using System.Linq;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Win32;

namespace ChatMCP.Installer
{
    /// <summary>Which of the three shortcuts an installation has or should have: the Desktop link and, in the Start menu, the launcher and the uninstaller.</summary>
    internal readonly record struct ShortcutPlan(bool Desktop, bool StartMenuLauncher, bool StartMenuUninstall)
    {
        internal static ShortcutPlan All => new(true, true, true);
        /// <summary>What the two check boxes of the wizard ask for (the Start menu choice covers its launcher and its uninstaller).</summary>
        internal static ShortcutPlan From(bool desktop, bool startMenu) => new(desktop, startMenu, startMenu);
    }

    public static class InstallerEngine
    {
        public const string AppName = "DatGold Studio";
        public const string AppDescription = "DatGold - Autonomous AI Coding Agent";
        internal const string StartMenuFolder = "DatGold";
        // Versions up to 3.10.1 made their shortcuts under the product's old name. Setup replaces them and the uninstaller removes them, so a machine never shows two names.
        internal const string LegacyAppName = "ChatMCP Studio";
        internal const string LegacyStartMenuFolder = "ChatMCP";
        public static string AppVersion => HubLifecycle.Version;
        public const string Publisher = "Phan Danh Dat";
        public const string RegistryKeyPath = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\ChatMCP";
        private const string ManifestName = InstalledCopy.ReceiptName; // the shell asks for the same file before it applies an update

        private static string NormalizeInstallDirectory(string directory)
        {
            var full = Path.GetFullPath(directory);
            var trimmed = full.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            if (string.Equals(trimmed, Path.GetPathRoot(full)?.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar), StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("A drive or share root cannot be an installation directory.");
            return trimmed;
        }

        internal static string SafePath(string directory, string relative)
        {
            var root = NormalizeInstallDirectory(directory);
            var result = Path.GetFullPath(Path.Combine(root, relative));
            if (Path.IsPathRooted(relative) || relative.Contains(':') ||
                !result.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Unsafe installation path.");
            for (var current = result; current != null; current = Path.GetDirectoryName(current))
            {
                try
                {
                    if ((File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0)
                        throw new InvalidOperationException("Installation paths cannot contain junctions or symbolic links.");
                }
                catch (FileNotFoundException) { }
                catch (DirectoryNotFoundException) { }
            }
            return result;
        }

        private static string FileDigest(string file)
        {
            using var stream = File.OpenRead(file);
            return Convert.ToHexString(SHA256.HashData(stream));
        }

        internal static Dictionary<string, string> ReadManifest(string directory)
        {
            var manifestPath = SafePath(directory, ManifestName);
            var files = JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllText(manifestPath))
                ?? throw new InvalidOperationException("Installation manifest is invalid.");
            foreach (var item in files)
            {
                SafePath(directory, item.Key);
                if (item.Value == null || item.Value.Length != 64 || !item.Value.All(Uri.IsHexDigit))
                    throw new InvalidOperationException("Installation manifest digest is invalid.");
            }
            var normalized = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var item in files)
            {
                string key;
                // the receipt of the INSTALLATION follows the path rules of a payload, but is not one: a path it names that breaks them is a damaged installation, not "This installer is damaged"
                try { key = InstallTransaction.Normalize(item.Key); }
                catch (IOException) { throw new InvalidOperationException("Installation manifest path is invalid: " + item.Key); }
                normalized.Add(key, item.Value);
            }
            return normalized;
        }

        internal static void ReplaceFile(string destination, Action<Stream> write)
        {
            // Replacing the directory entry breaks an existing hardlink instead
            // of overwriting the file behind an unrelated hardlink alias.
            var temporary = destination + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None)) write(stream);
                File.Move(temporary, destination, overwrite: true);
            }
            finally { if (File.Exists(temporary)) File.Delete(temporary); }
        }

        public static string GetDefaultInstallDir()
        {
            var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            return Path.Combine(localAppData, "Programs", "ChatMCP");
        }

        public static void Install(string targetDir, bool createDesktopShortcut, bool createStartMenuShortcut,
            Action<int, string> reportProgress) => Install(targetDir, ShortcutPlan.From(createDesktopShortcut, createStartMenuShortcut), reportProgress);

        /// <summary>Installs over <paramref name="targetDir"/> and makes exactly the shortcuts of <paramref name="plan"/> (an update passes what the installation already had).</summary>
        internal static void Install(string targetDir, ShortcutPlan plan, Action<int, string> reportProgress)
        {
            var logs = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ChatMCP", "logs");
            Directory.CreateDirectory(logs);
            var log = Path.Combine(logs, "install-" + DateTime.UtcNow.ToString("yyyyMMdd-HHmmss") + "-" + Guid.NewGuid().ToString("N") + ".log");
            File.WriteAllText(log, "DatGold installer " + AppVersion + " started " + DateTime.UtcNow.ToString("O") + Environment.NewLine);
            try
            {
                InstallCore(targetDir, plan, (percent, status) =>
                {
                    File.AppendAllText(log, percent + " " + status + Environment.NewLine);
                    reportProgress(percent, status);
                });
            }
            catch (Exception error)
            {
                File.AppendAllText(log, "FAILED " + error.GetType().Name + Environment.NewLine);
                throw new IOException(error.Message + " Installer log: " + log, error);
            }
        }

        private static void InstallCore(
            string targetDir,
            ShortcutPlan plan,
            Action<int, string> reportProgress)
        {
            targetDir = NormalizeInstallDirectory(targetDir);
            using var updateLock = HubLifecycle.AcquireUpdateLock(targetDir);
            try
            {
            var manifestPath = SafePath(targetDir, ManifestName);
            var previousFiles = File.Exists(manifestPath) ? ReadManifest(targetDir) : null;
            using var priorRegistration = Registry.CurrentUser.OpenSubKey(RegistryKeyPath);
            var legacyUpgrade = previousFiles == null && string.Equals(
                priorRegistration?.GetValue("InstallLocation") as string, targetDir, StringComparison.OrdinalIgnoreCase);
            InstallFiles(targetDir, previousFiles, legacyUpgrade, reportProgress);
            var uninstallerPath = SafePath(targetDir, "Uninstall.exe");

            var mainExePath = Path.Combine(targetDir, InstalledCopy.ProgramName);
            var iconPath = Path.Combine(targetDir, "assets", "icons", "chatmcp.ico");
            if (!File.Exists(iconPath))
            {
                iconPath = mainExePath;
            }

            // Create Shortcuts
            reportProgress(85, "Creating system shortcuts...");
            ReplaceShortcutsBestEffort(targetDir, iconPath, Environment.GetFolderPath(Environment.SpecialFolder.Desktop),
                Environment.GetFolderPath(Environment.SpecialFolder.Programs), plan, note => reportProgress(85, note));

            // Register in Windows Registry
            reportProgress(95, "Registering in Windows Installed Apps...");
            RegisterUninstallBestEffort(() => RegisterUninstall(targetDir, uninstallerPath, iconPath), note => reportProgress(95, note));

            reportProgress(100, "Installation complete!");
            }
            finally { updateLock.ReleaseMutex(); }
        }

        internal static void InstallFiles(string targetDir, Dictionary<string, string>? previousFiles,
            bool legacyUpgrade, Action<int, string> reportProgress)
        {
            using var transaction = new InstallTransaction(targetDir);
            // An earlier try of the rename below stopped after the folder had been renamed: the receipt still names CHATMCP-HUB/..., the files are in DATGOLD-HUB. The receipt follows the folder.
            previousFiles = ReceiptForFolders(targetDir, previousFiles, legacyUpgrade);
            reportProgress(5, "Validating and staging the complete installer...");
            using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("ChatMCP.Installer.payload.zip")
                ?? throw new InvalidOperationException("The standalone installer payload is missing. No files were replaced.").Tag("payload_invalid");
            using var archive = new ZipArchive(stream, ZipArchiveMode.Read);
            foreach (var entry in archive.Entries)
            {
                // Validate directories too, before ignoring their empty content.
                var relative = InstallTransaction.Normalize(entry.FullName.Replace('\\', '/').TrimEnd('/'));
                SafePath(targetDir, relative);
                if (string.IsNullOrEmpty(entry.Name)) continue;
                if (relative.Equals(ManifestName, StringComparison.OrdinalIgnoreCase) ||
                    relative.Equals(InstallTransaction.PendingName, StringComparison.OrdinalIgnoreCase) ||
                    relative.Equals("Uninstall.exe", StringComparison.OrdinalIgnoreCase))
                    throw new IOException("Reserved installer payload path.").Tag("payload_invalid");
                var target = SafePath(targetDir, relative);
                if (File.Exists(target) && !legacyUpgrade && previousFiles?.ContainsKey(relative) != true)
                    throw new InvalidOperationException("Installation would overwrite an unrelated file: " + relative);
                using var source = entry.Open();
                transaction.Add(relative, source);
            }
            // A renamed setup is still the same version. Use metadata, not its
            // filename or Installed Apps' old hard-coded DisplayVersion.
            using (var package = JsonDocument.Parse(File.ReadAllText(transaction.StagedPath(HubLifecycle.HubFolder + "/package.json"))))
                if (package.RootElement.GetProperty("version").GetString() != AppVersion)
                    throw new IOException("Installer and embedded Hub package versions differ.").Tag("payload_invalid");
            var desktopVersion = FileVersionInfo.GetVersionInfo(transaction.StagedPath(InstalledCopy.ProgramName)).ProductVersion?.Split('+')[0];
            if (desktopVersion != AppVersion) throw new IOException("Embedded desktop version differs from the installer.").Tag("payload_invalid");
            var manager = File.ReadAllText(transaction.StagedPath(HubLifecycle.HubFolder + "/lib/manager.mjs"));
            var hub = File.ReadAllText(transaction.StagedPath(HubLifecycle.HubFolder + "/hub.mjs"));
            if (!manager.Contains("export const VERSION = '" + AppVersion + "';") ||
                !hub.Contains("export const UI_BUILD = '" + AppVersion + "-react-agent';"))
                throw new IOException("Embedded Hub runtime version/build differs from the installer.").Tag("payload_invalid");
            var uninstallTarget = SafePath(targetDir, "Uninstall.exe");
            if (File.Exists(uninstallTarget) && !legacyUpgrade && previousFiles?.ContainsKey("Uninstall.exe") != true && !IsOwnBinary(uninstallTarget))
                throw new InvalidOperationException("Installation would overwrite an unrelated Uninstall.exe.");
            using (var self = File.OpenRead(Environment.ProcessPath ?? throw new IOException("Setup executable path is unavailable.")))
                transaction.Add("Uninstall.exe", self);
            reportProgress(35, "Checking running tasks and stopping the installed Hub...");
            HubLifecycle.StopInstalledHub(targetDir).GetAwaiter().GetResult();
            CloseRunningProcesses(targetDir);
            if (HubLifecycle.ListenerPid() != null)
                throw new IOException("A listener appeared during upgrade. No files were replaced.");
            // The Hub is stopped, so its folder can be renamed (see RenameLegacyHubFolder); the receipt of the setup that made it is read under the new name from here on.
            var renamed = RenameHubFolderForUpdate(targetDir, ref previousFiles, legacyUpgrade, reportProgress);
            UndoRenameUnlessRetained(targetDir, renamed, () =>
            {
                var installedFiles = transaction.Files.ToDictionary(x => x.Key, x => x.Value, StringComparer.OrdinalIgnoreCase);
                if (previousFiles != null)
                    foreach (var previous in previousFiles)
                    {
                        if (installedFiles.ContainsKey(previous.Key)) continue;
                        var obsolete = SafePath(targetDir, previous.Key);
                        if (File.Exists(obsolete) && string.Equals(FileDigest(obsolete), previous.Value, StringComparison.OrdinalIgnoreCase))
                            transaction.RemoveObsolete(previous.Key);
                    }
                using (var manifest = new MemoryStream(JsonSerializer.SerializeToUtf8Bytes(installedFiles)))
                    transaction.Add(ManifestName, manifest); // Ownership receipt is committed LAST.
                transaction.Commit(reportProgress);
            });
            // When the folder could not be renamed, the commit removed the files that the receipt of the setup that made CHATMCP-HUB lists (not the ones somebody changed); the folders that held them go too.
            // Best effort and folders only: a file that is still there keeps its folder, and a failure here leaves clutter, never a broken installation.
            PruneEmptyFolders(Path.Combine(targetDir, HubLifecycle.LegacyHubFolder));
        }

        /// <summary>The receipt as the folders are now: when the folder of the old name is gone and the one of the new name is there (the rename was done by an earlier try of this update that did not finish), the receipt names its files under the new name.</summary>
        internal static Dictionary<string, string>? ReceiptForFolders(string targetDir, Dictionary<string, string>? receipt, bool legacyUpgrade) =>
            receipt != null && !legacyUpgrade && !Directory.Exists(Path.Combine(targetDir, HubLifecycle.LegacyHubFolder)) && Directory.Exists(Path.Combine(targetDir, HubLifecycle.HubFolder))
                ? RenameHubKeys(receipt)
                : receipt;

        /// <summary>Renames the folder of the old name (see <see cref="RenameLegacyHubFolder"/>) of an installation that has a receipt, and when it did, makes <paramref name="receipt"/> name its files under the new name.</summary>
        internal static bool RenameHubFolderForUpdate(string targetDir, ref Dictionary<string, string>? receipt, bool legacyUpgrade, Action<int, string> reportProgress, int attempts = 20, int delayMilliseconds = 500)
        {
            if (receipt == null || legacyUpgrade || !RenameLegacyHubFolder(targetDir, reportProgress, attempts, delayMilliseconds)) return false;
            receipt = RenameHubKeys(receipt);
            return true;
        }

        /// <summary>
        /// The receipt of an installation made up to 3.11.0 names the files of its Hub under CHATMCP-HUB/. Once the folder is called DATGOLD-HUB, the same files are named under DATGOLD-HUB/ (a name that only
        /// begins like the folder is not the folder).
        /// </summary>
        internal static Dictionary<string, string> RenameHubKeys(Dictionary<string, string> files)
        {
            var legacy = HubLifecycle.LegacyHubFolder + "/";
            var renamed = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var item in files)
                renamed[item.Key.StartsWith(legacy, StringComparison.OrdinalIgnoreCase) ? HubLifecycle.HubFolder + "/" + item.Key.Substring(legacy.Length) : item.Key] = item.Value;
            return renamed;
        }

        /// <summary>
        /// An installation made up to 3.11.0 keeps its Hub in CHATMCP-HUB, thousands of files with the runtimes. Writing all of them again under DATGOLD-HUB, and taking the old ones away, costs several times what any
        /// other update costs (on a hosted runner it did not finish in four minutes), so the folder is RENAMED, after the Hub has been stopped, and the update then replaces in it what changed, like any other. Returns
        /// false, and changes nothing, when there is no such folder, when the new name is taken, when the folder is a link, or when Windows refuses the rename (a program that has a file in it open, tried again for a few
        /// seconds): the update then goes file by file, as it would without this.
        /// </summary>
        internal static bool RenameLegacyHubFolder(string targetDir, Action<int, string> reportProgress, int attempts = 20, int delayMilliseconds = 500)
        {
            var legacy = Path.Combine(targetDir, HubLifecycle.LegacyHubFolder);
            var current = Path.Combine(targetDir, HubLifecycle.HubFolder);
            var folder = new DirectoryInfo(legacy);
            if (!folder.Exists || (folder.Attributes & FileAttributes.ReparsePoint) != 0 || Directory.Exists(current) || File.Exists(current)) return false;
            for (var attempt = 1; ; attempt++)
            {
                try
                {
                    Directory.Move(legacy, current);
                    reportProgress(36, "Renamed the Hub folder " + HubLifecycle.LegacyHubFolder + " to " + HubLifecycle.HubFolder + "; only the files that changed are replaced.");
                    return true;
                }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException)
                {
                    if (attempt >= attempts)
                    {
                        reportProgress(36, "The Hub folder could not be renamed (" + error.GetType().Name + "); updating file by file, which takes longer.");
                        return false;
                    }
                    System.Threading.Thread.Sleep(delayMilliseconds);
                }
            }
        }

        /// <summary>
        /// Runs <paramref name="work"/> (the commit of the update). When it fails after the folder was renamed, and the files are as they were (it throws anything but the AggregateException of a rollback that was not
        /// whole), the folder gets its old name back: the version in place looks for its Hub there. A rollback that was not whole keeps its backup, which names DATGOLD-HUB: recovery and the next try work on that name.
        /// </summary>
        internal static void UndoRenameUnlessRetained(string targetDir, bool renamed, Action work)
        {
            try { work(); }
            catch (Exception error) when (renamed && error is not AggregateException)
            {
                // A move never merges folders and never replaces one: if the old name is taken again, or the folder cannot be moved, it throws, and the folder keeps the new name.
                try { Directory.Move(Path.Combine(targetDir, HubLifecycle.HubFolder), Path.Combine(targetDir, HubLifecycle.LegacyHubFolder)); }
                catch (Exception moveError) when (moveError is IOException or UnauthorizedAccessException) { /* the next try of the update follows the receipt to the new name (see ReceiptForFolders) */ }
                throw;
            }
        }

        /// <summary>Removes the folders under <paramref name="directory"/> that hold nothing, and the folder itself when it ends up empty. Never removes a file, never enters a link, ignores what it cannot remove.</summary>
        internal static void PruneEmptyFolders(string directory)
        {
            try
            {
                var folder = new DirectoryInfo(directory);
                if (!folder.Exists || (folder.Attributes & FileAttributes.ReparsePoint) != 0) return;
                foreach (var child in folder.EnumerateDirectories()) PruneEmptyFolders(child.FullName);
                if (!folder.EnumerateFileSystemInfos().Any()) folder.Delete();
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { /* the folder stays; the installation is whole */ }
        }

        /// <summary>
        /// Puts an installation back that an update left behind its marker (see <see cref="InstallRecovery"/>), under the same lock as an install and an uninstall, with the same care for a Hub that does work and for the
        /// window of the app. Nothing is looked at, stopped or written when there is no marker (an installation that is whole keeps its Hub), and a repair that would be refused is refused BEFORE anything is stopped
        /// (a refusal changes nothing, not even a Hub that somebody started by hand). Throws <see cref="RecoveryException"/> for the repair's own refusals and the tagged exceptions of the steps before it.
        /// </summary>
        internal static RecoveryResult Recover(string targetDir, Action<int, string> reportProgress)
        {
            targetDir = NormalizeInstallDirectory(targetDir);
            using var updateLock = HubLifecycle.AcquireUpdateLock(targetDir);
            try
            {
                if (!InstallRecovery.MarkerPending(targetDir)) return RecoveryResult.NothingToRepair;
                var logs = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ChatMCP", "logs");
                Directory.CreateDirectory(logs);
                var log = Path.Combine(logs, "recover-" + DateTime.UtcNow.ToString("yyyyMMdd-HHmmss") + "-" + Guid.NewGuid().ToString("N") + ".log");
                File.WriteAllText(log, "DatGold installer " + AppVersion + " began a repair " + DateTime.UtcNow.ToString("O") + Environment.NewLine);
                void Say(int percent, string status)
                {
                    File.AppendAllText(log, percent + " " + status + Environment.NewLine);
                    reportProgress(percent, status);
                }
                try
                {
                    InstallRecovery.Check(targetDir);
                    Say(5, "Checking tasks and stopping the installed Hub...");
                    HubLifecycle.StopInstalledHub(targetDir).GetAwaiter().GetResult();
                    CloseRunningProcesses(targetDir);
                    return InstallRecovery.Run(targetDir, Say);
                }
                catch (Exception error)
                {
                    File.AppendAllText(log, "FAILED " + error.GetType().Name + (error is RecoveryException refused ? " " + refused.Code : "") + Environment.NewLine);
                    throw;
                }
            }
            finally { updateLock.ReleaseMutex(); }
        }

        /// <summary>The shortcuts the wizard asks for, under the DatGold names: the Desktop link, and the Start menu folder with the launcher and the uninstaller.</summary>
        internal static void CreateShortcuts(string installDir, string iconPath, string desktopDir, string programsDir, bool createDesktop, bool createStartMenu) =>
            CreateShortcuts(installDir, iconPath, desktopDir, programsDir, ShortcutPlan.From(createDesktop, createStartMenu));

        internal static void CreateShortcuts(string installDir, string iconPath, string desktopDir, string programsDir, ShortcutPlan plan)
        {
            var launcher = Path.Combine(installDir, InstalledCopy.ProgramName);
            // Each shortcut of the plan is tried, whatever happened to the one before it: a Desktop folder that refuses does not cost the Start menu its two. The first failure is thrown once all were tried
            // (setup reports it and goes on, see ReplaceShortcutsBestEffort).
            Exception? failure = null;
            void Try(Action make) { try { make(); } catch (Exception error) { failure ??= error; } }
            if (plan.Desktop)
                Try(() => CreateShortcut(Path.Combine(desktopDir, $"{AppName}.lnk"), launcher, installDir, iconPath, AppDescription));
            if (plan.StartMenuLauncher || plan.StartMenuUninstall)
            {
                var folder = Path.Combine(programsDir, StartMenuFolder);
                Try(() => Directory.CreateDirectory(folder));
                if (plan.StartMenuLauncher)
                    Try(() => CreateShortcut(Path.Combine(folder, $"{AppName}.lnk"), launcher, installDir, iconPath, AppDescription));
                if (plan.StartMenuUninstall)
                    Try(() => CreateShortcut(Path.Combine(folder, $"Uninstall {AppName}.lnk"), Path.Combine(installDir, "Uninstall.exe"), installDir, iconPath, $"Uninstall {AppName}"));
            }
            if (failure != null) System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(failure).Throw();
        }

        /// <summary>
        /// Which of the three shortcuts <paramref name="installDir"/> has now, under the DatGold name or the old one (releases up to 3.10.1 made theirs as ChatMCP Studio, and the first update starts from one of
        /// those): the ones that point into this installation. A shortcut that exists but cannot be read counts as present, because a shortcut that is missing after an update looks like a broken update and an extra one does not.
        /// An update makes exactly these again (after it has removed the old ones), so that a shortcut the person deleted stays deleted.
        /// </summary>
        internal static ShortcutPlan DetectShortcuts(string installDir, string desktopDir, string programsDir)
        {
            var launcher = Path.Combine(installDir, InstalledCopy.ProgramName);
            var uninstaller = Path.Combine(installDir, "Uninstall.exe");
            bool Has(string folder, string appName, bool uninstall, string target) => PointsInto(Path.Combine(folder, uninstall ? $"Uninstall {appName}.lnk" : $"{appName}.lnk"), target);
            return new ShortcutPlan(
                Has(desktopDir, AppName, false, launcher) || Has(desktopDir, LegacyAppName, false, launcher),
                Has(Path.Combine(programsDir, StartMenuFolder), AppName, false, launcher) || Has(Path.Combine(programsDir, LegacyStartMenuFolder), LegacyAppName, false, launcher),
                Has(Path.Combine(programsDir, StartMenuFolder), AppName, true, uninstaller) || Has(Path.Combine(programsDir, LegacyStartMenuFolder), LegacyAppName, true, uninstaller));
        }

        private static bool PointsInto(string shortcutPath, string expectedTarget)
        {
            if (!File.Exists(shortcutPath)) return false;
            try
            {
                var shellType = Type.GetTypeFromProgID("WScript.Shell");
                if (shellType == null) return true;
                dynamic shell = Activator.CreateInstance(shellType)!;
                dynamic shortcut = shell.CreateShortcut(shortcutPath);
                var target = (string)shortcut.TargetPath;
                return string.IsNullOrWhiteSpace(target) || string.Equals(Path.GetFullPath(target), Path.GetFullPath(expectedTarget), StringComparison.OrdinalIgnoreCase);
            }
            catch (Exception) { return true; }
        }

        /// <summary>
        /// What setup does with shortcuts: the old-named ones that belong to this installation go, whatever the wizard's choices are (the machine then shows one name),
        /// and the ones the wizard asks for are made under the new name. A shortcut that cannot be removed is reported through <paramref name="note"/> and does not stop setup.
        /// </summary>
        internal static void ReplaceShortcuts(string installDir, string iconPath, string desktopDir, string programsDir, bool createDesktop, bool createStartMenu, Action<string>? note = null) =>
            ReplaceShortcuts(installDir, iconPath, desktopDir, programsDir, ShortcutPlan.From(createDesktop, createStartMenu), note);

        internal static void ReplaceShortcuts(string installDir, string iconPath, string desktopDir, string programsDir, ShortcutPlan plan, Action<string>? note = null)
        {
            RemoveShortcutSet(installDir, desktopDir, programsDir, LegacyAppName, LegacyStartMenuFolder, note);
            CreateShortcuts(installDir, iconPath, desktopDir, programsDir, plan);
        }

        /// <summary>
        /// <see cref="ReplaceShortcuts(string, string, string, string, ShortcutPlan, Action{string}?)"/>, except that a shortcut that cannot be made is reported through <paramref name="note"/> (the text holds no path) and does not stop the installation:
        /// by the time shortcuts are made the new files are in place and the transaction is committed, and an update that has replaced every file must not say that it failed for a Start menu folder.
        /// </summary>
        internal static void ReplaceShortcutsBestEffort(string installDir, string iconPath, string desktopDir, string programsDir, ShortcutPlan plan, Action<string> note)
        {
            try { ReplaceShortcuts(installDir, iconPath, desktopDir, programsDir, plan, note); }
            catch (Exception error) { note("Could not make every shortcut (" + error.GetType().Name + "). The installation itself is complete."); }
        }

        /// <summary>What the uninstaller does: both name sets go, still only the shortcuts that point into this installation.</summary>
        internal static void RemoveShortcuts(string installDir, string desktopDir, string programsDir, Action<string>? note = null)
        {
            RemoveShortcutSet(installDir, desktopDir, programsDir, AppName, StartMenuFolder, note);
            RemoveShortcutSet(installDir, desktopDir, programsDir, LegacyAppName, LegacyStartMenuFolder, note);
        }

        private static void RemoveShortcutSet(string installDir, string desktopDir, string programsDir, string appName, string startMenuFolder, Action<string>? note)
        {
            var launcher = Path.Combine(installDir, InstalledCopy.ProgramName);
            var folder = Path.Combine(programsDir, startMenuFolder);
            TryRemoveOwnedShortcut(Path.Combine(desktopDir, $"{appName}.lnk"), launcher, note);
            TryRemoveOwnedShortcut(Path.Combine(folder, $"{appName}.lnk"), launcher, note);
            TryRemoveOwnedShortcut(Path.Combine(folder, $"Uninstall {appName}.lnk"), Path.Combine(installDir, "Uninstall.exe"), note);
            try
            {
                // Only an empty folder: whatever else a person put there stays.
                if (Directory.Exists(folder) && !Directory.EnumerateFileSystemEntries(folder).Any()) Directory.Delete(folder);
            }
            catch (Exception error) { note?.Invoke($"Could not remove the Start Menu folder {folder}: {error.Message}"); }
        }

        private static void TryRemoveOwnedShortcut(string shortcutPath, string expectedTarget, Action<string>? note)
        {
            try { RemoveOwnedShortcut(shortcutPath, expectedTarget); }
            catch (Exception error) { note?.Invoke($"Could not remove the shortcut {shortcutPath}: {error.Message}"); }
        }

        /// <summary>
        /// Makes one shortcut. Whatever goes wrong is THROWN (a folder that is not there, a file that Windows refuses to write, a computer without Windows Script Host): it used to be swallowed here, so the
        /// "Could not make every shortcut" of <see cref="ReplaceShortcutsBestEffort"/> could be said for a Start menu folder that cannot be made and for nothing else.
        /// </summary>
        public static void CreateShortcut(string shortcutPath, string targetPath, string workingDir, string iconPath, string description)
        {
            var shellType = Type.GetTypeFromProgID("WScript.Shell")
                ?? throw new InvalidOperationException("Windows Script Host (WScript.Shell) is not available on this computer, so a shortcut cannot be made.");
            dynamic shell = Activator.CreateInstance(shellType)!;
            dynamic shortcut = shell.CreateShortcut(shortcutPath);
            shortcut.TargetPath = targetPath;
            shortcut.WorkingDirectory = workingDir;
            shortcut.WindowStyle = 1; // Normal window
            shortcut.Description = description;
            if (File.Exists(iconPath))
            {
                shortcut.IconLocation = $"{iconPath},0";
            }
            shortcut.Save();
        }

        /// <summary>Writes the entry of Windows Settings > Apps > Installed apps. Throws what the registry throws; setup calls it through <see cref="RegisterUninstallBestEffort"/>.</summary>
        public static void RegisterUninstall(string installDir, string uninstallerPath, string iconPath)
        {
            using var key = Registry.CurrentUser.CreateSubKey(RegistryKeyPath)
                ?? throw new IOException("Windows did not open the registry key of the Installed apps entry.");
            key.SetValue("DisplayName", AppName);
            key.SetValue("DisplayVersion", AppVersion);
            key.SetValue("Publisher", Publisher);
            key.SetValue("InstallLocation", installDir);
            key.SetValue("UninstallString", $"\"{uninstallerPath}\"");
            key.SetValue("DisplayIcon", $"{iconPath},0");
            key.SetValue("URLInfoAbout", "https://github.com/pddczpl/DatGold-CodingAgent");
            key.SetValue("HelpLink", "https://github.com/pddczpl/DatGold-CodingAgent/tree/main/docs");
            key.SetValue("NoModify", 1, RegistryValueKind.DWord);
            key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        }

        /// <summary>
        /// The entry in Installed apps is not worth failing an installation for, for the reason <see cref="ReplaceShortcutsBestEffort"/> gives: the files are in place and the transaction is committed. A registry that
        /// refuses is reported through <paramref name="note"/> (the kind of failure, not its text, which may hold a path) instead of being swallowed, so the installer log says why the entry is missing.
        /// </summary>
        internal static void RegisterUninstallBestEffort(Action register, Action<string> note)
        {
            try { register(); }
            catch (Exception error) { note("Could not register DatGold in Windows Installed apps (" + error.GetType().Name + "). The installation itself is complete; Uninstall.exe in its folder removes it."); }
        }

        /// <summary>
        /// Removes the installation. Returns what could not be done and is not worth failing for (a shortcut that stays, the entry in Installed apps), one sentence each, for the caller to show. Throws when
        /// the Hub or the app cannot be stopped or when a file cannot be removed; the receipt, the shortcuts and the entry in Installed apps are then still there, so the uninstaller can be run again.
        /// </summary>
        public static IReadOnlyList<string> Uninstall(string installDir, Action<int, string> reportProgress)
        {
            installDir = NormalizeInstallDirectory(installDir);
            var manifestPath = SafePath(installDir, ManifestName);
            if (!File.Exists(manifestPath))
                throw new InvalidOperationException("Installation manifest is missing. Reinstall before uninstalling; user data has not been deleted.");
            var installedFiles = ReadManifest(installDir);
            using var updateLock = HubLifecycle.AcquireUpdateLock(installDir);
            try
            {
            if (File.Exists(SafePath(installDir, InstallTransaction.PendingName)))
                throw new IOException("An update that stopped halfway has to be repaired before uninstalling. Run DatGoldSetup.exe: it offers to put the files back. Nothing was removed.");
            reportProgress(10, "Checking tasks and stopping the installed Hub...");
            HubLifecycle.StopInstalledHub(installDir).GetAwaiter().GetResult();
            CloseRunningProcesses(installDir);

            var notes = RemoveInstallation(installDir, installedFiles, Environment.GetFolderPath(Environment.SpecialFolder.Desktop),
                Environment.GetFolderPath(Environment.SpecialFolder.Programs), () => Unregister(installDir), reportProgress);

            // The running uninstaller cannot remove its own image. A narrowly scoped
            // helper waits for this process and deletes that one unchanged file only.
            var self = Environment.ProcessPath ?? "";
            var installedUninstaller = SafePath(installDir, "Uninstall.exe");
            if (string.Equals(self, installedUninstaller, StringComparison.OrdinalIgnoreCase) &&
                installedFiles.TryGetValue("Uninstall.exe", out var selfDigest))
            {
                var literal = installedUninstaller.Replace("'", "''");
                var command = $"Wait-Process -Id {Environment.ProcessId} -ErrorAction SilentlyContinue; " +
                    $"if ((Test-Path -LiteralPath '{literal}') -and ((Get-FileHash -LiteralPath '{literal}' -Algorithm SHA256).Hash -eq '{selfDigest}')) {{ Remove-Item -LiteralPath '{literal}' -Force }}";
                // The helper must not inherit this process's PSModulePath: started from PowerShell 7 it would lose Get-FileHash and leave Uninstall.exe behind.
                var helper = HubLifecycle.WindowsPowerShell(command);
                helper.WindowStyle = ProcessWindowStyle.Hidden;
                Process.Start(helper);
            }

            reportProgress(100, notes.Count == 0 ? "Uninstall completed successfully!" : "Uninstall completed; " + notes.Count + " step(s) could not be done.");
            return notes;
            }
            finally { updateLock.ReleaseMutex(); }
        }

        /// <summary>The entry in Installed apps goes when it is this installation's (a second installation in another folder keeps the entry that names it).</summary>
        private static void Unregister(string installDir)
        {
            using var key = Registry.CurrentUser.OpenSubKey(RegistryKeyPath);
            var registeredDirectory = key?.GetValue("InstallLocation") as string;
            if (string.Equals(registeredDirectory, installDir, StringComparison.OrdinalIgnoreCase))
                Registry.CurrentUser.DeleteSubKeyTree(RegistryKeyPath, throwOnMissingSubKey: false);
        }

        /// <summary>
        /// What an uninstall removes once the Hub and the app are stopped, in the order that leaves a way back: the files first, the receipt after them, the shortcuts next and the entry in Installed apps LAST.
        /// The files are the step that fails for a reason outside the uninstaller (a program holds one open). It used to be the last step, after the shortcuts and the entry were gone: a held file then left
        /// files on the disk and nothing in Windows to start the uninstaller again with. Now every file is tried, and when one could not be removed the run stops there with a sentence that names it; the
        /// receipt, the shortcuts and the entry are untouched and a second run finishes the work. A shortcut or an entry that cannot be removed does not stop anything: it is reported through
        /// <paramref name="reportProgress"/> and returned, one sentence each. <paramref name="unregister"/> removes the entry (the registry of the person in the uninstaller, a stand-in in the tests).
        /// </summary>
        internal static IReadOnlyList<string> RemoveInstallation(string installDir, Dictionary<string, string> installedFiles, string desktopDir, string programsDir,
            Action unregister, Action<int, string> reportProgress)
        {
            var notes = new List<string>();
            void Note(int percent, string text) { notes.Add(text); reportProgress(percent, text); }

            reportProgress(30, "Removing application files...");
            // Remove only unchanged owned files. Never recursively delete a directory:
            // it may contain settings or documents created after installation.
            var currentExe = Environment.ProcessPath ?? "";
            var held = new List<string>();
            foreach (var item in installedFiles)
            {
                var file = SafePath(installDir, item.Key);
                if (file.Equals(currentExe, StringComparison.OrdinalIgnoreCase) || !File.Exists(file)) continue;
                try { if (string.Equals(FileDigest(file), item.Value, StringComparison.OrdinalIgnoreCase)) File.Delete(file); }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException) { held.Add(item.Key); }
            }
            if (held.Count > 0)
                throw new IOException((held.Count == 1 ? "A file of DatGold could not be removed: " + held[0] : held.Count + " files of DatGold could not be removed (the first: " + held[0] + ")") +
                    ". Another program has it open, or Windows refused. Close that program and run the uninstaller again: the shortcuts and the entry in Windows Installed apps were kept for that. User data has not been deleted.");
            File.Delete(SafePath(installDir, ManifestName));

            reportProgress(70, "Removing Desktop and Start Menu shortcuts...");
            RemoveShortcuts(installDir, desktopDir, programsDir, note => Note(70, note));

            reportProgress(90, "Unregistering from Windows...");
            try { unregister(); }
            catch (Exception error) { Note(90, "Could not remove DatGold from Windows Installed apps (" + error.GetType().Name + "). Its files and shortcuts are removed; the entry that is left does nothing, and Windows offers to remove it."); }
            return notes;
        }

        private static void RemoveOwnedShortcut(string shortcutPath, string expectedTarget)
        {
            if (!File.Exists(shortcutPath)) return;
            var shellType = Type.GetTypeFromProgID("WScript.Shell")!;
            dynamic shell = Activator.CreateInstance(shellType)!;
            dynamic shortcut = shell.CreateShortcut(shortcutPath);
            // The shell keeps a target as its long path, so both sides are read the way Windows reads a path (a setup started from a short 8.3 spelling still finds its own).
            var target = (string)shortcut.TargetPath;
            if (!string.IsNullOrWhiteSpace(target) &&
                string.Equals(Path.GetFullPath(target), Path.GetFullPath(expectedTarget), StringComparison.OrdinalIgnoreCase))
                File.Delete(shortcutPath);
        }

        private const int ErrorAccessDenied = 5;

        /// <summary>
        /// Asks the installed app (the program called ChatMCP.exe that lives in <paramref name="installDir"/>, and no other program of that name) to close, and gives it <paramref name="waitMilliseconds"/>;
        /// one that is still there then stops the setup with window_open before any file is replaced. The wait is a parameter so that the test of the refusal does not have to sit through five seconds.
        /// <paramref name="running"/> is the list of programs to look at: the processes of the system with this name when it is null, pretend ones in a test.
        /// </summary>
        internal static void CloseRunningProcesses(string installDir, int waitMilliseconds = 5000, Func<IEnumerable<IRunningProgram>>? running = null)
        {
            var expected = Path.Combine(installDir, InstalledCopy.ProgramName);
            foreach (var proc in (running ?? (() => Programs(Process.GetProcessesByName("ChatMCP"))))())
            {
                using (proc)
                {
                    try
                    {
                        string? image;
                        // A program that will not say what it runs, not even by the name of its file ("Access is denied": one of another user, a protected one), is not ours to close and does not stop the
                        // setup. Only this answer is passed over: a program that is unreadable for another reason, or an installed app that cannot be asked to close, still stops it.
                        try { image = proc.ImageFile(); }
                        catch (Win32Exception error) when (error.NativeErrorCode == ErrorAccessDenied) { continue; }
                        if (!string.Equals(image, expected, StringComparison.OrdinalIgnoreCase)) continue;
                        proc.RequestClose();
                        if (!proc.WaitForExit(waitMilliseconds))
                            throw new IOException("Close the installed DatGold window before upgrading. No files were replaced.").Tag("window_open");
                    }
                    catch (InvalidOperationException) { /* Process already exited. */ }
                }
            }
        }

        /// <summary>A program that runs, as the closing step looks at it: the file it runs, a request to close its window, and a wait for its end. The real ones are processes; a test hands in pretend ones.</summary>
        internal interface IRunningProgram : IDisposable
        {
            /// <summary>The file the program runs, or null. Throws what the operating system throws when it will not say (access denied for a program of another user, a protected one).</summary>
            string? ImageFile();
            void RequestClose();
            bool WaitForExit(int milliseconds);
        }

        private sealed class SystemProgram : IRunningProgram
        {
            private readonly Process process;
            internal SystemProgram(Process process) { this.process = process; }
            public string? ImageFile()
            {
                try { return process.MainModule?.FileName; }
                catch (Win32Exception error) when (error.NativeErrorCode == ErrorAccessDenied)
                {
                    // The module list needs the right to read the memory of the program, which a program that runs elevated, or as another user, refuses. The name of its file needs much less: asked for that way,
                    // an elevated installed app is still known for what it is. Only a program that refuses even that (a protected one, another user's) stays "access denied", and is passed over.
                    var named = ShellProcess.ImageOf(process.Id, out _);
                    if (named == null) throw;
                    return named;
                }
            }
            public void RequestClose() => process.CloseMainWindow();
            public bool WaitForExit(int milliseconds) => process.WaitForExit(milliseconds);
            public void Dispose() => process.Dispose();
        }

        /// <summary>Processes of the system, as the programs the closing step looks at.</summary>
        internal static IEnumerable<IRunningProgram> Programs(IEnumerable<Process> processes) => processes.Select(process => (IRunningProgram)new SystemProgram(process));

        /// <summary>Whether a file is one of this product's own binaries, by the four fields Windows shows under Properties > Details.</summary>
        private static bool IsOwnBinary(string path)
        {
            try
            {
                if (!File.Exists(path)) return false;
                var info = FileVersionInfo.GetVersionInfo(path);
                return IsOwnVersionInfo(info.ProductName, info.FileDescription, info.InternalName, info.OriginalFilename);
            }
            catch
            {
                return false;
            }
        }

        /// <summary>
        /// A name of the product in ANY of the fields is enough. The setup was called ChatMCPSetup.exe (product "ChatMCP Studio Setup" up to 3.10.0, "DatGold Studio Setup" with
        /// the old file name in 3.10.1 and 3.10.2) and is DatGoldSetup.exe from the release after 3.10.2: the Uninstall.exe that an earlier version made carries the old names and one
        /// made by the new setup carries the new ones, and an installation may hold either.
        /// </summary>
        internal static bool IsOwnVersionInfo(string? product, string? description, string? internalName, string? originalFilename)
        {
            foreach (var field in new[] { product, description, internalName, originalFilename })
                if (field != null && (field.Contains("ChatMCP", StringComparison.OrdinalIgnoreCase) || field.Contains("DatGold", StringComparison.OrdinalIgnoreCase))) return true;
            return false;
        }
    }
}
