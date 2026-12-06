import 'package:flutter/material.dart';

import 'dashboard_panels.dart';
import 'monitor_model.dart';

class MonitorApp extends StatelessWidget {
  const MonitorApp({required this.model, super.key});

  final MonitorModel model;

  @override
  Widget build(BuildContext context) => MaterialApp(
    debugShowCheckedModeBanner: false,
    title: 'Zook Monitor',
    theme: ThemeData(
      fontFamily: 'Roboto',
      colorScheme: ColorScheme.fromSeed(seedColor: const Color(0xff214f46)),
      scaffoldBackgroundColor: const Color(0xfff3f6f5),
    ),
    home: MonitorDashboard(model: model),
  );
}

class MonitorDashboard extends StatefulWidget {
  const MonitorDashboard({required this.model, super.key});

  final MonitorModel model;

  @override
  State<MonitorDashboard> createState() => _MonitorDashboardState();
}

class _MonitorDashboardState extends State<MonitorDashboard> {
  @override
  void initState() {
    super.initState();
    widget.model.start();
  }

  @override
  void dispose() {
    widget.model.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: widget.model,
    builder: (context, _) => Scaffold(
      appBar: AppBar(
        title: const Text('Zook Monitor'),
        actions: [
          TextButton.icon(
            key: const Key('refresh'),
            onPressed: widget.model.loading ? null : widget.model.refresh,
            icon: const Icon(Icons.refresh),
            label: const Text('Refresh'),
          ),
          const SizedBox(width: 16),
        ],
      ),
      body: _body(),
    ),
  );

  Widget _body() {
    final model = widget.model;
    final data = model.snapshot;
    if (data == null && model.loading && !model.failed) {
      return const Center(
        child: CircularProgressIndicator(key: Key('loading')),
      );
    }
    if (data == null) {
      return const Center(
        child: Text('Cannot reach the monitor', key: Key('unavailable')),
      );
    }
    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 1080),
        child: ListView(
          padding: const EdgeInsets.fromLTRB(20, 14, 20, 32),
          children: [
            if (model.failed)
              const Text(
                'Refresh failed. Showing last successful sample.',
                key: Key('stale'),
              ),
            if (!model.failed && data['stale'] == true)
              const Text(
                'Checks are late. Showing last successful sample.',
                key: Key('late-sample'),
              ),
            if (model.loading) const LinearProgressIndicator(),
            Text(
              data['origin'] as String,
              style: Theme.of(context).textTheme.headlineSmall,
            ),
            Text('Last sample  ${sampleTime(data['sampledAt'])}'),
            const SizedBox(height: 22),
            ChecksPanel(data: data),
            const SizedBox(height: 22),
            AutomationPanel(data: data),
            const SizedBox(height: 22),
            IncidentsPanel(data: data, onOpen: _open),
          ],
        ),
      ),
    );
  }

  void _open(String id) => showDialog<void>(
    context: context,
    builder: (context) => IncidentDialog(result: widget.model.incident(id)),
  );
}
