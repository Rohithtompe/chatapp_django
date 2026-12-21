# Use PyMySQL (pure Python, no C compiler needed on Windows/XAMPP) as the MySQL driver.
import pymysql

pymysql.version_info = (2, 2, 1, 'final', 0)  # satisfy Django's mysqlclient version check
pymysql.install_as_MySQLdb()
