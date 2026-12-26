using Android.Content;
using Android.Database;
using Android.OS;
using Android.Provider;
using Android.Webkit;

namespace ProjektStatusBoard.Mobile;

/// <summary>
/// Gibt einzelne Dateien an andere Apps weiter: einen Anhang zum Ansehen (nur lesen) und der Kamera den Platz für ihr Foto.
/// Nicht exportiert – Zugriff hat nur, wem die App eine Adresse ausdrücklich freigibt.
/// </summary>
[ContentProvider([Authority], Name = "at.projektstatusboard.FileProvider", Exported = false, GrantUriPermissions = true)]
public class FileProvider : ContentProvider
{
    private const string Authority = "at.projektstatusboard.app.dateien";
    private static string PhotoDir => Path.Combine(Application.Context.CacheDir!.AbsolutePath, "kamera");

    public static Android.Net.Uri AttachmentUri(string project, string file) => Address("anhang", project, file);

    public static string UpdateDir => Path.Combine(Application.Context.CacheDir!.AbsolutePath, "updates");

    public static Android.Net.Uri UpdateUri(string file) => Address("update", Path.GetFileName(file));

    public static Android.Net.Uri PhotoUri(string name)
    {
        Directory.CreateDirectory(PhotoDir);
        return Address("kamera", name);
    }

    public static void DeletePhotos()
    {
        try { Directory.Delete(PhotoDir, recursive: true); } catch (IOException) { }
    }

    public static string MimeOf(string file) =>
        MimeTypeMap.Singleton!.GetMimeTypeFromExtension(Path.GetExtension(file).TrimStart('.').ToLowerInvariant()) ?? "application/octet-stream";

    private static Android.Net.Uri Address(params string[] parts)
    {
        var builder = new Android.Net.Uri.Builder().Scheme("content")!.Authority(Authority)!;
        foreach (var part in parts) builder.AppendPath(part);
        return builder.Build()!;
    }

    private static string? Resolve(Android.Net.Uri uri) => uri.PathSegments switch
    {
        ["anhang", var project, var file] => Backend.Instance.Api.Store.AttachmentPath(project, file),
        ["kamera", var name] when name == Path.GetFileName(name) && name[0] != '.' => Path.Combine(PhotoDir, name),
        ["update", var name] when name == Path.GetFileName(name) && name[0] != '.' => Path.Combine(UpdateDir, name),
        _ => null
    };

    public override bool OnCreate() => true;

    public override ParcelFileDescriptor? OpenFile(Android.Net.Uri uri, string mode)
    {
        var path = Resolve(uri) ?? throw new Java.IO.FileNotFoundException();
        var photo = uri.PathSegments![0] == "kamera";
        if (!photo && mode != "r") throw new Java.IO.FileNotFoundException("nur lesen");
        return ParcelFileDescriptor.Open(new Java.IO.File(path), ParcelFileDescriptor.ParseMode(mode));
    }

    // Name und Größe – danach fragen die meisten Apps
    public override ICursor? Query(Android.Net.Uri uri, string[]? projection, string? selection, string[]? selectionArgs, string? sortOrder)
    {
        if (Resolve(uri) is not { } path) return null;
        var columns = (projection ?? [IOpenableColumns.DisplayName, IOpenableColumns.Size])
            .Where(c => c is IOpenableColumns.DisplayName or IOpenableColumns.Size).ToArray();
        var cursor = new MatrixCursor(columns, 1);
        var row = cursor.NewRow()!;
        foreach (var column in columns)
        {
            if (column == IOpenableColumns.DisplayName) row.Add(Path.GetFileName(path));
            else row.Add(Java.Lang.Long.ValueOf(File.Exists(path) ? new FileInfo(path).Length : 0));
        }
        return cursor;
    }

    public override string? GetType(Android.Net.Uri uri) => MimeOf(uri.LastPathSegment ?? "");
    public override Android.Net.Uri? Insert(Android.Net.Uri uri, ContentValues? values) => null;
    public override int Delete(Android.Net.Uri uri, string? selection, string[]? selectionArgs) => 0;
    public override int Update(Android.Net.Uri uri, ContentValues? values, string? selection, string[]? selectionArgs) => 0;
}
