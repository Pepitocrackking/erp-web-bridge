# Instalar el agente en un comercio

Para quien instala (un técnico del comercio o tú). El agente corre en un equipo con Windows dentro de la red del comercio, lee
el ERP (Saint, Odoo o Chrystal) y envía los cambios a la nube. **Solo hace conexiones de salida por HTTPS**: no hay que abrir
ningún puerto en el router.

El instalador es **un solo comando**. Comprueba todo antes de tocar nada y, si algo falla, no deja nada instalado.

## Qué necesitas antes

| Qué | Dónde se consigue |
|---|---|
| Un equipo con **Windows 10 / Server 2016** o más nuevo y **PowerShell 5.1** (ya viene con Windows) | El comercio |
| **Permisos de administrador** en ese equipo | El comercio |
| El **paquete** `erp-agent-<versión>.zip` y su **suma SHA-256** (te la manda quien lo preparó, por otro medio) | Quien administra la plataforma: `node scripts/build-agent-package.mjs --version 1.0.0` |
| La **dirección de la API** y la **clave del agente** de la tienda | El panel de la tienda (la clave se muestra una vez; guárdala) |
| Un **usuario restringido del ERP** para el agente. **Nunca `sa`.** | El administrador de SQL Server del comercio, con el script del paso 1 de [saint-pilot.md](saint-pilot.md): solo lee los datos maestros y solo escribe borradores de pedido |
| Que el equipo llegue al **servidor del ERP** (nombre o IP y puerto) y a **internet por el puerto 443** | El comercio |

## Instalar

1. **Comprueba el paquete.** En PowerShell: `Get-FileHash .\erp-agent-1.0.0.zip -Algorithm SHA256` y compara con la suma que te
   mandaron. Si no coincide, no lo uses.
2. **Descomprime** el zip en una carpeta, por ejemplo `C:\Temp\erp-agent`.
3. **Prueba primero sin instalar** (no necesita administrador y no escribe nada):

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install.ps1 -CheckOnly `
     -ApiUrl https://api.tu-tienda.com -Erp saint -Server 192.168.1.10 -Database SAINT01 -User erp_agent
   ```

   Te pide la clave del agente y la contraseña de la base (no se muestran al escribirlas) y muestra:

   ```
   Paquete verificado (las sumas SHA-256 coinciden).
   Comprobando antes de instalar (no se escribe nada todavía)...
     [ok    ] API: api.tu-tienda.com respondió y aceptó la clave del agente
     [ok    ] ERP: se leyeron 311 productos y 48 clientes
     [ok    ] Login del ERP: solo puede leer los datos maestros y escribir borradores de pedido
   ```

4. **Instala.** Abre PowerShell **como administrador** en esa carpeta y repite el comando **sin `-CheckOnly`**. Si abres
   PowerShell normal, Windows pide confirmación (UAC) y la clave y la contraseña se piden en la ventana nueva.

   Termina con: `Conectado, versión 1.0.0: el agente ya envía el catálogo a la nube.`

### Qué hace el instalador

1. Verifica las sumas de `SHA256SUMS` (detecta un paquete dañado o incompleto).
2. **Comprueba** la API, el ERP y que el login sea el restringido. Si algo falla, **se detiene y no instala nada**.
3. Copia `erp-agent.exe` a `C:\Program Files\ErpAgent` (solo los administradores pueden escribir ahí: nadie puede reemplazar
   el programa que corre como servicio) y deja la configuración y los datos en `C:\ProgramData\ErpAgent`.
4. Instala el **servicio de Windows** `ErpAgent` (cuenta `LocalService`, arranque automático, se reinicia solo si falla) con la
   clave y la cadena de conexión **cifradas** con el equipo (DPAPI).
5. Lo arranca y **espera a que la nube lo vea conectado** (un latido y una sincronización posteriores al arranque).
6. Si algo falla en el camino, **deshace lo que creó** y guarda un registro sin secretos en `%TEMP%\erp-agent-setup-*.log`.

Los **pedidos hacia el ERP quedan apagados** al instalar: el agente solo lee. Se activan cuando el comercio lo aprueba
(ver [saint-pilot.md](saint-pilot.md), paso 5) poniendo `orders.enabled: true` en `C:\ProgramData\ErpAgent\agent.yaml` y
reiniciando el servicio, o instalando con `-Orders`.

## Opciones

| Opción | Para qué |
|---|---|
| `-ApiUrl`, `-Erp saint\|odoo\|chrystal` | Dirección de la API y tipo de ERP |
| `-Server`, `-Port`, `-Instance`, `-Database`, `-User` | Conexión a SQL Server o PostgreSQL. Con instancia con nombre: `-Instance SQLEXPRESS` |
| `-Encrypt trust\|true\|disable` | Cifrado de la conexión a SQL Server: `trust` (por defecto: cifra sin verificar el certificado, lo habitual en una red local), `true` (exige certificado válido) o `disable` (solo pruebas) |
| `-OdooUrl` | Dirección de Odoo |
| `-Mapping <ruta>` | Mapeo o variante de **otra versión de Saint** (por defecto, el del paquete, que es el del sandbox) |
| `-Dir`, `-BinDir`, `-ServiceName` | Carpeta de datos, carpeta del ejecutable y nombre del servicio (varios agentes en un equipo) |
| `-Orders` | Activa los pedidos hacia el ERP como borradores |
| `-CheckOnly` | Solo comprueba; no escribe nada ni pide administrador |
| `-NoService` | Deja la configuración lista pero no instala el servicio |
| `-Yes` | No pregunta nada: falla si falta un dato (para instalar desde un script). La clave y la contraseña, por `ERP_AGENT_API_KEY` y `ERP_AGENT_DB_PASSWORD` |
| `-Force` | Reemplaza un `agent.yaml` existente (guarda una copia) |
| `-Keep` | Si algo falla después de instalar, no deshace (para investigar) |
| `-Wait 5m` | Cuánto esperar a que la nube vea el servicio conectado (por defecto 2 minutos) |

La clave y la contraseña **no tienen parámetro** a propósito: lo que va en la línea de comandos lo ve cualquiera que liste los
procesos del equipo.

## Si algo falla

El asistente dice qué pasó y qué hacer. Los casos más comunes:

| Mensaje | Qué hacer |
|---|---|
| `API: ... rechazó la clave del agente` | Copia la clave completa del panel; si se rotó, usa la nueva ([secrets.md](secrets.md)) |
| `API: no se pudo hablar con ...` | Revisa internet y la dirección; el agente solo necesita salida por el puerto 443 |
| `ERP: no se pudieron leer los productos ... Login failed` | Usuario o contraseña equivocados, o el login no tiene permiso de lectura sobre las tablas del mapeo |
| `ERP: ... timeout` / `connection refused` | El equipo no llega al servidor: firewall de Windows en el servidor, puerto 1433 (o el de la instancia), SQL Server con TCP/IP activado |
| `ERP: el mapeo no leyó ningún producto` | Tu versión de Saint usa otros nombres: `erp-agent validate` y una variante (`-Mapping`), ver [saint-validation.md](saint-validation.md) |
| `Login del ERP: ... puede escribir fuera de los borradores` | El usuario tiene permisos de más. No se instala nada con él: crea el restringido (paso 1 de [saint-pilot.md](saint-pilot.md)) |
| `El paquete está dañado o incompleto` | Descomprímelo de nuevo o pide el paquete otra vez |
| `el servicio arrancó pero la nube no recibió su latido` | Mira el registro del agente en `C:\ProgramData\ErpAgent\data\erp-agent.log` y la conexión a internet |

Para investigar un fallo sin que el asistente deshaga lo hecho, usa `-Keep`.

## Desinstalar

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall
```

Quita el servicio y el ejecutable. **La configuración y los datos se conservan** (`C:\ProgramData\ErpAgent`: `agent.yaml`, la
base local y el registro), por si se vuelve a instalar. Para borrarlos también: `-Uninstall -RemoveData` (solo borra una carpeta
que contenga un `agent.yaml`, así un `-Dir` equivocado no borra otra cosa).

## Para quien prepara el paquete

```
node scripts/build-agent-package.mjs --version 1.0.0
```

Compila el agente con esa versión y deja `dist/agent-package/erp-agent-1.0.0.zip`. Imprime la **suma SHA-256 del zip**: mándala
al instalador **por otro canal** (WhatsApp, una llamada), no dentro del paquete. `SHA256SUMS` dentro del paquete solo detecta
archivos dañados; la suma del zip es la que prueba que lo recibido es lo que preparaste.

El paquete lleva los mapeos del sandbox de cada ERP. Para un Saint real, genera la variante con `erp-agent validate` y pásala
con `-Mapping`.

Para activar la actualización automática firmada, ver [agent-update.md](agent-update.md) (viene desactivada). Probada de
punta a punta con `scripts\test-agent-installer.ps1` (administrador).
