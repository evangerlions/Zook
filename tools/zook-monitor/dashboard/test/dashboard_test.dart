import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:zook_monitor_dashboard/dashboard.dart';
import 'package:zook_monitor_dashboard/monitor_model.dart';

class FakeApi extends MonitorApi {
  bool broken = false;
  bool recovered = false;
  bool late = false;

  @override
  Future<Document> load(String path, [Map<String, String>? query]) async {
    if (broken) throw StateError('Network unavailable');
    if (path == '/monitor/incident') {
      return {
        'id': query!['id'],
        'state': 'open',
        'severity': 'critical',
        'context': [],
      };
    }
    return {
      'origin': 'https://test.example',
      'stale': late,
      'checks': {
        'process': {'status': 'ok'},
        'appConfig': {'status': recovered ? 'ok' : 'down'},
      },
      'incidents': [
        {
          'id': 'test',
          'signal': 'service',
          'state': recovered ? 'resolved' : 'open',
          'openedAt': 0,
          'investigation': 'pending',
        },
      ],
      'automation': {'ops': true},
    };
  }
}

void main() {
  testWidgets('inspect an incident then refresh to see the recovery', (
    tester,
  ) async {
    final api = FakeApi();
    await tester.pumpWidget(MonitorApp(model: MonitorModel(api)));
    await tester.pumpAndSettle();
    expect(find.text('DOWN'), findsOneWidget);
    await tester.scrollUntilVisible(
      find.byKey(const ValueKey('incident-test')),
      260,
    );
    await tester.tap(find.byKey(const ValueKey('incident-test')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('incident-details')), findsOneWidget);
    await tester.tap(find.byKey(const Key('close-incident')));
    await tester.pumpAndSettle();
    api.recovered = true;
    await tester.tap(find.byKey(const Key('refresh')));
    await tester.pumpAndSettle();
    expect(find.text('service · resolved'), findsOneWidget);
    api.late = true;
    await tester.tap(find.byKey(const Key('refresh')));
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(find.byKey(const Key('late-sample')), -260);
    expect(find.byKey(const Key('late-sample')), findsOneWidget);
    api.broken = true;
    await tester.tap(find.byKey(const Key('refresh')));
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(find.byKey(const Key('stale')), -260);
    expect(find.byKey(const Key('stale')), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });
}
