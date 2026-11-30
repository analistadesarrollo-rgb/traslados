import co.com.codesa.superflex.trayicon.server.DatacenterHTTPServer;
import java.util.concurrent.CountDownLatch;

/**
 * Lanzador headless para DatacenterHTTPServer dentro de superflex-tray-icon.jar.
 * Evita SystemTray / JOptionPane en contenedores Linux sin entorno grafico,
 * exponiendo los endpoints reales (/mac, /estado, /version, etc.) en el puerto 9494.
 */
public class TrayServerMain {
  public static void main(String[] args) throws Exception {
    System.setProperty("java.awt.headless", "true");
    boolean useHttps = false;
    String envHttps = System.getenv("SUPERFLEX_TRAY_HTTPS");
    if (envHttps != null) {
      useHttps = "true".equalsIgnoreCase(envHttps.trim()) || "1".equals(envHttps.trim());
    }
    for (String arg : args) {
      if ("--https".equalsIgnoreCase(arg)) {
        useHttps = true;
      }
    }

    final DatacenterHTTPServer server = new DatacenterHTTPServer(useHttps);
    server.start();
    System.out.println(
        "[superflex-tray-headless] DatacenterHTTPServer iniciado en puerto 9494 (https="
            + useHttps
            + ")");

    final CountDownLatch stopLatch = new CountDownLatch(1);
    Runtime.getRuntime()
        .addShutdownHook(
            new Thread(
                () -> {
                  try {
                    server.stop();
                  } catch (Throwable ignored) {
                  }
                  stopLatch.countDown();
                }));

    stopLatch.await();
  }
}
