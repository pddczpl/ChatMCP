using ChatMCP.Native;

// What a page may ask the shell to open in the SYSTEM browser: the release pages of the project, and nothing else. A link that opens a new window used to be forwarded to the
// preview tab only, whose frame cannot show github.com, so "What's new" opened nothing in the desktop app. The decision is made on the PARSED address and the opener is handed the
// address as it was parsed (AbsoluteUri), so the check and what the browser opens cannot disagree about a dot segment, a backslash, an encoded slash, a trailing dot or a user name.
//
// The repository was renamed on 2026-12-09 (docs/NAMING.md). The release folder under its new name opens, and so, for a while, does the same folder under its former name, which GitHub
// redirects and which a page or a saved notice of an earlier version may still carry: every rule below is run against both, and the look-alikes of both names are refused.
internal static class LinkTests
{
    private const string Repository = "https://github.com/pddczpl/DatGold-CodingAgent";
    private const string Former = "https://github.com/pddczpl/ChatMCP"; // the address of the repository until 2026-12-09
    private const string Notes = Repository + "/releases/tag/v3.10.2";

    private static string? Open(string? address) => OpenLink.TryGetExternalLink(address, out var external) ? external : null;

    internal static void Run(TestKit kit)
    {
        Rules(kit, Repository, "the repository");
        Rules(kit, Former, "the former address of the repository");

        // ---- addresses with no repository in them -----------------------------------------------------------------------------------------------------
        var noRepository = new (string Why, string? Address)[]
        {
            ("nothing", null), ("an empty string", ""), ("a space", " "),
            ("data:", "data:text/html,<script>1</script>"), ("about:blank", "about:blank"), ("chrome:", "chrome://settings"),
            ("a protocol handler of Windows (ms-msdt:)", "ms-msdt:/id PCWDiagnostic /skip force /param \"IT_BrowseForFile=x\""),
            ("a protocol handler of Windows (ms-settings:)", "ms-settings:privacy"), ("a protocol handler of an application (steam:)", "steam://run/1"),
            ("the start page", "https://github.com/"),
        };
        foreach (var (why, address) in noRepository)
            kit.Check(Open(address) == null, "not opened in the system browser: " + why);

        // ---- names that only look like one of the two ------------------------------------------------------------------------------------------------
        var lookAlikes = new (string Why, string Address)[]
        {
            ("the new name with a letter more", "https://github.com/pddczpl/DatGold-CodingAgentX/releases/tag/v3.10.2"),
            ("the new name with a letter less", "https://github.com/pddczpl/DatGold-CodingAgen/releases/tag/v3.10.2"),
            ("the first part of the new name", "https://github.com/pddczpl/DatGold/releases/tag/v3.10.2"),
            ("the new name up to its dash", "https://github.com/pddczpl/DatGold-/releases/tag/v3.10.2"),
            ("the new name with an underscore for its dash", "https://github.com/pddczpl/DatGold_CodingAgent/releases/tag/v3.10.2"),
            ("the new name in small letters", "https://github.com/pddczpl/datgold-codingagent/releases/tag/v3.10.2"),
            ("the new name in capitals", "https://github.com/pddczpl/DATGOLD-CODINGAGENT/releases/tag/v3.10.2"),
            ("the former name with a letter more", "https://github.com/pddczpl/ChatMCPX/releases/tag/v3.10.2"),
            ("the former name in small letters", "https://github.com/pddczpl/chatmcp/releases/tag/v3.10.2"),
            ("the former name as a folder of the new repository", "https://github.com/pddczpl/DatGold-CodingAgent/ChatMCP/releases/tag/v3.10.2"),
            ("the new name as a folder of the former repository", "https://github.com/pddczpl/ChatMCP/DatGold-CodingAgent/releases/tag/v3.10.2"),
            ("the two names joined", "https://github.com/pddczpl/ChatMCPDatGold-CodingAgent/releases/tag/v3.10.2"),
            ("one name left for the other through dot segments", "https://github.com/pddczpl/ChatMCP/releases/../../DatGold-CodingAgent/releases/tag/v3.10.2"),
        };
        foreach (var (why, address) in lookAlikes)
            kit.Check(Open(address) == null, "not opened in the system browser: " + why);

        // what is not opened there keeps its old road: the page is told, and the preview tab decides (OpenLink.TryCreateMessage is untouched)
        kit.Check(OpenLink.TryCreateMessage("https://github.com.evil.example/pddczpl/DatGold-CodingAgent/releases/tag/v3.10.2", out _), "a link that is not on the list is still forwarded to the page, as before");
        kit.Check(OpenLink.TryCreateMessage("http://127.0.0.1:3007/#preview", out _) && Open("http://127.0.0.1:3007/#preview") == null, "so is a link to the app itself, and it never reaches the system browser");
        kit.Check(!OpenLink.TryCreateMessage("javascript:1", out _) && !OpenLink.TryCreateMessage("ms-settings:privacy", out _), "and a scheme that is not http or https is still dropped");
        kit.Check(Open(Notes) == Notes && Open(Former + "/releases/tag/v3.10.2") == Former + "/releases/tag/v3.10.2", "the opener is handed each address under its own name: the former one is not rewritten (GitHub redirects it)");
    }

    /// <summary>Every rule of the allow-list, for one address of the repository (https://github.com/owner/name, as the project writes it).</summary>
    private static void Rules(TestKit kit, string repository, string label)
    {
        var path = repository["https://github.com".Length..];   // /owner/name
        var releases = repository + "/releases/";
        var notes = releases + "tag/v3.10.2";
        var tail = path + "/releases/tag/v3.10.2";                 // the path of the notes, for another host or scheme
        string Opens(string what) => what + " (" + label + ")";

        // ---- what opens ---------------------------------------------------------------------------------------------------------------------------------
        kit.Check(Open(notes) == notes, Opens("the release notes of the project open in the system browser"));
        kit.Check(Open("HTTPS://GitHub.COM" + tail) == notes, Opens("the scheme and the host may be written in any letter case; the opener gets them as parsed"));
        kit.Check(Open(releases + "latest") == releases + "latest", Opens("the Latest release page opens"));
        kit.Check(Open(releases) == releases, Opens("so does the list of releases (the prefix itself)"));
        kit.Check(Open(notes + "?expanded=true#notes") == notes + "?expanded=true#notes", Opens("a query and a fragment on a release page go on with it"));
        kit.Check(Open(notes + "?download=1") == notes + "?download=1", Opens("and the word download in a query is no path: the page it names is a page"));

        // ---- what does not -------------------------------------------------------------------------------------------------------------------------------
        var refused = new (string Why, string? Address)[]
        {
            ("a relative path", path + "/releases/"), ("a path with no host", path[1..] + "/releases/tag/v1"),
            // the scheme
            ("http", "http://github.com" + tail), ("ftp", "ftp://github.com" + path + "/releases/"),
            ("javascript:", "javascript:window.open('" + releases + "')"), ("file:", "file:///C:" + path + "/releases/"),
            ("a protocol handler of Windows (search-ms:)", "search-ms:query=x&crumb=location:" + releases),
            // the host
            ("a host that only starts with github.com", "https://github.com.evil.example" + tail),
            ("github.com in the path of another host", "https://evil.example/github.com" + path + "/releases/"),
            ("github.com as the user name of another host", "https://github.com@evil.example" + path + "/releases/"),
            ("a subdomain", "https://gist.github.com" + path + "/releases/"), ("a trailing dot on the host", "https://github.com." + tail),
            ("a host with a letter that only looks like an i", "https://g" + char.ConvertFromUtf32(0x0456) + "thub.com" + tail),
            ("an address of the machine", "https://127.0.0.1" + path + "/releases/"), ("an address of the machine as an IPv6 literal", "https://[::1]" + path + "/releases/"),
            ("a backslash where the host ends", "https://github.com\\@evil.example" + path + "/releases/"), ("a backslash before the path", "https://github.com" + path.Replace('/', '\\') + "\\releases\\tag\\v1"),
            // a user name, a password or a port
            ("a user name and a password", "https://user:secret@github.com" + tail), ("a user name", "https://user@github.com" + path + "/releases/"),
            ("a port", "https://github.com:8443" + path + "/releases/"), ("the default port written out", "https://github.com:443" + tail),
            ("an empty port", "https://github.com:" + path + "/releases/"),
            // the path
            ("the repository", repository + "/"), ("the releases page with no slash after it", repository + "/releases"),
            ("another page of the repository", repository + "/issues/1"), ("a path that only starts with releases", repository + "/releasesevil/tag/v1"),
            ("the repository in small letters", "https://github.com" + path.ToLowerInvariant() + "/releases/tag/v3.10.2"),
            ("the owner in another letter case", "https://github.com" + path.Replace("pddczpl", "PDDCZPL") + "/releases/tag/v3.10.2"),
            ("a repository whose name starts with the name", repository + "-fork/releases/tag/v1"), ("another owner", "https://github.com/evil" + path + "/releases/"),
            ("an empty segment at the start of the path", "https://github.com/" + path + "/releases/tag/v1"),
            ("dot segments that leave the releases folder", releases + "../../../evil/x"), ("encoded dot segments", releases + "%2e%2e/%2e%2e/evil"),
            ("encoded dot segments in capitals", releases + "%2E%2E/evil"), ("a dot segment that stays inside", releases + "./tag/v3.10.2"),
            ("an encoded slash", releases + "..%2f..%2fevil"), ("an encoded backslash", releases + "tag%5c..%5cevil"),
            ("a backslash in the path", repository + "/releases\\..\\evil"),
            // a release PAGE, never a download: a link into releases/download or releases/latest/download makes the browser fetch a file (the installer) the moment it is opened
            ("a download of an asset of a release", releases + "download/v3.10.2/DatGoldSetup.exe"),
            ("a download of an asset of the latest release", releases + "latest/download/DatGoldSetup.exe"),
            ("a download segment in capitals", releases + "DOWNLOAD/v3.10.2/DatGoldSetup.exe"),
            ("a download segment with a letter written as an escape", releases + "%64ownload/v3.10.2/DatGoldSetup.exe"),
            ("a download segment at the end", releases + "latest/download"), ("the folder of downloads", releases + "download/"),
            ("a download segment in the middle of the path", notes + "/download/x"),
            // spellings that .NET reads as a path INSIDE the releases folder: only the text as written tells them from the good ones (the opener is given the parsed address, but a link that is written like this is not a release page)
            ("a backslash in the path that stays inside the releases folder", repository + "/releases\\tag/v1"),
            ("an encoded dot segment that stays inside", releases + "%2e/tag/v3.10.2"),
            ("an encoded dot segment in capitals that stays inside", releases + "%2E/tag/v3.10.2"),
            ("an encoded dot segment that cancels the segment before it", releases + "x/%2e%2e/tag/v3.10.2"),
            // characters that are not part of an address
            ("a space at the end", notes + " "), ("a space at the start", " " + notes), ("a line break at the end", notes + "\n"), ("a tab in the path", releases + "\ttag/v1"),
            ("a null character", notes + "\0"), ("a character that is not ASCII", releases + "tag/v" + char.ConvertFromUtf32(0x00E9)),
            ("an address over 2048 characters", releases + "tag/v" + new string('1', 2100)),
        };
        foreach (var (why, address) in refused)
            kit.Check(Open(address) == null, "not opened in the system browser: " + why + " (" + label + ")");
    }
}
