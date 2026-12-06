import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

typedef Document = Map<String, Object?>;

class MonitorApi {
  Future<Document> load(String path, [Map<String, String>? query]) async {
    const fixtureOrigin = String.fromEnvironment('ZOOK_MONITOR_FIXTURE_ORIGIN');
    final base = fixtureOrigin.isEmpty ? Uri.base : Uri.parse(fixtureOrigin);
    final uri = base.resolve(path).replace(queryParameters: query);
    final response = await http.get(uri).timeout(const Duration(seconds: 5));
    if (response.statusCode != 200) throw StateError('Monitor unavailable');
    return (jsonDecode(response.body) as Map).cast<String, Object?>();
  }
}

class MonitorModel extends ChangeNotifier {
  MonitorModel(this.api);

  final MonitorApi api;
  Document? snapshot;
  bool loading = false;
  bool failed = false;
  bool _disposed = false;
  Timer? _timer;

  void start() {
    unawaited(refresh());
    _timer = Timer.periodic(const Duration(seconds: 15), (_) => refresh());
  }

  Future<void> refresh() async {
    if (loading || _disposed) return;
    loading = true;
    notifyListeners();
    try {
      snapshot = await api.load('/monitor/status');
      failed = false;
    } catch (_) {
      failed = true;
    } finally {
      loading = false;
      if (!_disposed) notifyListeners();
    }
  }

  Future<Document> incident(String id) =>
      api.load('/monitor/incident', {'id': id});

  @override
  void dispose() {
    _disposed = true;
    _timer?.cancel();
    super.dispose();
  }
}
