using System.Collections.Concurrent;
using System.Globalization;
using System.Text.RegularExpressions;
using Jellyfin.Database.Implementations;
using Jellyfin.Database.Implementations.Entities;
using MediaBrowser.Controller.Entities;
using MediaBrowser.Controller.Entities.Movies;
using MediaBrowser.Controller.Entities.TV;
using MediaBrowser.Controller.Library;
using MediaBrowser.Model.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.BackdropPicker;

/// <summary>
/// Keeps the backdrops of films, shows and seasons in the order of their files (backdrop, backdrop1, backdrop2 ...).
/// Jellyfin 12.4 stores no order: each time an item is saved its pictures get new random ids, and they are read back
/// in the order of the ids. So the wrong backdrop can come first in lists right away, and everywhere once the item is
/// read from the database again, as after a restart. Here the rows keep their ids and trade contents, so that the
/// order of the ids is that of the files. The whole library is gone through at startup, then every item that is saved.
/// </summary>
public sealed partial class BackdropOrder : BackgroundService
{
    private static readonly TimeSpan Wait = TimeSpan.FromSeconds(3);

    private readonly ILibraryManager _library;
    private readonly IDbContextFactory<JellyfinDbContext> _database;
    private readonly ILogger<BackdropOrder> _logger;
    private readonly ConcurrentDictionary<Guid, byte> _saved = new();

    public BackdropOrder(ILibraryManager library, IDbContextFactory<JellyfinDbContext> database, ILogger<BackdropOrder> logger)
    {
        _library = library;
        _database = database;
        _logger = logger;
    }

    // Only the names Jellyfin gives the pictures it saves; any others have no order to go by
    [GeneratedRegex(@"^(.*?)(backdrop|fanart)-?(\d{0,4})$", RegexOptions.IgnoreCase)]
    private static partial Regex Numbered();

    /// <summary>The places of the pictures in the order of their files, or null when they are in order or the names don't tell.</summary>
    internal static int[]? InOrder(IReadOnlyList<string> paths)
    {
        if (paths.Count < 2)
        {
            return null;
        }

        string? series = null;
        var numbers = new int[paths.Count];
        for (var i = 0; i < paths.Count; i++)
        {
            var path = paths[i].Replace('\\', '/');
            var slash = path.LastIndexOf('/') + 1;
            var m = Numbered().Match(Path.GetFileNameWithoutExtension(path[slash..]));
            var name = path[..slash] + m.Groups[1].Value + m.Groups[2].Value;
            if (!m.Success || (series ??= name) != name)
            {
                return null;
            }

            numbers[i] = m.Groups[3].Length == 0 ? 0 : int.Parse(m.Groups[3].Value, CultureInfo.InvariantCulture);
        }

        var order = Enumerable.Range(0, numbers.Length).OrderBy(i => numbers[i]).ToArray();
        return order.Select((from, to) => from == to).All(same => same) ? null : order;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        _library.ItemUpdated += OnSaved;
        _library.ItemAdded += OnSaved;
        try
        {
            var everything = true;
            while (true)
            {
                await Task.Delay(Wait, stoppingToken).ConfigureAwait(false);
                if (!PickerClient.IsConfigured)
                {
                    _saved.Clear();
                    everything = true;
                    continue;
                }

                try
                {
                    if (everything)
                    {
                        var n = await RestoreAsync(await OutOfOrderAsync(stoppingToken).ConfigureAwait(false), stoppingToken).ConfigureAwait(false);
                        everything = false;
                        _logger.LogInformation("Backdrop order: checked the library, {Count} title(s) put right", n);
                    }

                    var ids = _saved.Keys.ToList();
                    ids.ForEach(id => _saved.TryRemove(id, out _));
                    await RestoreAsync(ids, stoppingToken).ConfigureAwait(false);
                }
                catch (Exception e) when (!stoppingToken.IsCancellationRequested)
                {
                    _logger.LogWarning("Backdrop order: the check failed: {Message}", e.Message);
                    await Task.Delay(TimeSpan.FromMinutes(1), stoppingToken).ConfigureAwait(false);
                }
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
        }
        finally
        {
            _library.ItemUpdated -= OnSaved;
            _library.ItemAdded -= OnSaved;
        }
    }

    private void OnSaved(object? sender, ItemChangeEventArgs e)
    {
        if (e.Item is Movie or Series or Season)
        {
            _saved[e.Item.Id] = 0;
        }
    }

    private async Task<List<Guid>> OutOfOrderAsync(CancellationToken ct)
    {
        var db = await _database.CreateDbContextAsync(ct).ConfigureAwait(false);
        await using (db.ConfigureAwait(false))
        {
            var rows = await db.BaseItemImageInfos.AsNoTracking()
                .Where(i => i.ImageType == ImageInfoImageType.Backdrop)
                .OrderBy(i => i.ItemId).ThenBy(i => i.Id)
                .Select(i => new { i.ItemId, i.Path })
                .ToListAsync(ct).ConfigureAwait(false);
            return rows.GroupBy(r => r.ItemId).Where(g => InOrder(g.Select(r => r.Path).ToList()) is not null).Select(g => g.Key).ToList();
        }
    }

    private async Task<int> RestoreAsync(List<Guid> ids, CancellationToken ct)
    {
        var fixedOnes = 0;
        foreach (var id in ids)
        {
            ct.ThrowIfCancellationRequested();
            if (_library.GetItemById(id) is not (Movie or Series or Season))
            {
                continue;
            }

            try
            {
                if (await RestoreRowsAsync(id, ct).ConfigureAwait(false))
                {
                    fixedOnes++;
                }

                // The one Jellyfin holds in memory. Read again after the rows, in case it was dropped meanwhile
                if (_library.GetItemById(id) is { } item)
                {
                    RestoreItem(item);
                }
            }
            catch (DbUpdateException)
            {
                // Saved by Jellyfin at the same moment: nothing was written, and the item is tried again
                _saved[id] = 0;
            }
        }

        return fixedOnes;
    }

    private async Task<bool> RestoreRowsAsync(Guid id, CancellationToken ct)
    {
        var db = await _database.CreateDbContextAsync(ct).ConfigureAwait(false);
        await using (db.ConfigureAwait(false))
        {
            var rows = await db.BaseItemImageInfos
                .Where(i => i.ItemId == id && i.ImageType == ImageInfoImageType.Backdrop)
                .OrderBy(i => i.Id)
                .ToListAsync(ct).ConfigureAwait(false);
            if (InOrder(rows.Select(r => r.Path).ToList()) is not { } order)
            {
                return false;
            }

            var pictures = order.Select(i => (rows[i].Path, rows[i].DateModified, rows[i].Width, rows[i].Height, rows[i].Blurhash)).ToList();
            for (var i = 0; i < rows.Count; i++)
            {
                (rows[i].Path, rows[i].DateModified, rows[i].Width, rows[i].Height, rows[i].Blurhash) = pictures[i];
            }

            // One transaction. If the item was saved in between the ids are gone, and nothing is written
            await db.SaveChangesAsync(ct).ConfigureAwait(false);
            return true;
        }
    }

    private static void RestoreItem(BaseItem item)
    {
        var all = item.ImageInfos;
        var places = Enumerable.Range(0, all.Length).Where(i => all[i].Type == ImageType.Backdrop).ToArray();
        if (InOrder(places.Select(i => all[i].Path).ToList()) is not { } order)
        {
            return;
        }

        var right = (ItemImageInfo[])all.Clone();
        for (var i = 0; i < places.Length; i++)
        {
            right[places[i]] = all[places[order[i]]];
        }

        item.ImageInfos = right;
    }
}
